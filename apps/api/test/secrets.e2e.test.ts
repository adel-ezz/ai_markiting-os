import type { INestApplication } from '@nestjs/common';
import pg from 'pg';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SecretsService, secretContext } from '../src/secrets/secrets.service.js';
import { SecretVault } from '../src/security/secret-vault.service.js';
import {
  addMember,
  adminPool,
  createCompany,
  createTestApp,
  errorCode,
  registerUser,
  type TestUser,
} from './helpers.js';

const VALUE = 'EAAG-live-access-token-0123456789-abcd';

describe('Encrypted credential storage', () => {
  let app: INestApplication;
  let server: App;
  let pool: pg.Pool;
  let owner: TestUser;
  let company: { id: string };
  let secretId: string;

  beforeAll(async () => {
    ({ app, server } = await createTestApp());
    pool = adminPool();
    owner = await registerUser(server, 'owner');
    company = await createCompany(owner);
    const res = await owner.agent
      .post(`/api/v1/companies/${company.id}/secrets`)
      .set('x-csrf-token', owner.csrf)
      .send({ provider: 'meta', label: 'Meta token', value: VALUE })
      .expect(201);
    secretId = (res.body as { id: string }).id;
  });
  afterAll(async () => {
    await app.close();
    await pool.end();
  });

  it('never returns the secret value over the API', async () => {
    const list = await owner.agent.get(`/api/v1/companies/${company.id}/secrets`).expect(200);
    const text = JSON.stringify(list.body);
    expect(text).not.toContain(VALUE);
    expect(text).not.toMatch(/ciphertext|wrappedKey/);
    expect(text).toContain('••••abcd');
  });

  it('stores only ciphertext at rest', async () => {
    const { rows } = await pool.query<{ ciphertext: Buffer; wrapped_key: Buffer }>(
      'SELECT ciphertext, wrapped_key FROM secrets WHERE id = $1',
      [secretId],
    );
    const row = rows[0];
    expect(row).toBeDefined();
    expect(row?.ciphertext.includes(Buffer.from(VALUE))).toBe(false);
    expect(row?.wrapped_key.length).toBe(12 + 16 + 32);
  });

  it('decrypts internally for adapters and audits every use', async () => {
    const value = await app
      .get(SecretsService)
      .reveal(company.id, secretId, 'test', { requestId: 't', ip: null, userAgent: null });
    expect(value).toBe(VALUE);
    const { rowCount } = await pool.query(
      "SELECT 1 FROM audit_events WHERE action = 'secret.use' AND target_id = $1",
      [secretId],
    );
    expect(rowCount).toBe(1);
  });

  it('ciphertext copied to another tenant cannot be decrypted (AAD binding)', async () => {
    const { rows } = await pool.query<{
      key_version: number;
      wrapped_key: Buffer;
      ciphertext: Buffer;
    }>('SELECT key_version, wrapped_key, ciphertext FROM secrets WHERE id = $1', [secretId]);
    const r = rows[0];
    if (!r) throw new Error('missing row');
    const vault = app.get(SecretVault);
    expect(() =>
      vault.decrypt(
        { keyVersion: r.key_version, wrappedKey: r.wrapped_key, ciphertext: r.ciphertext },
        secretContext('00000000-0000-4000-8000-000000000000', secretId),
      ),
    ).toThrow();
  });

  it('applies RBAC to secrets', async () => {
    const marketer = await registerUser(server, 'marketer');
    const creative = await registerUser(server, 'creative');
    await addMember(owner, company.id, marketer.email, 'marketer');
    await addMember(owner, company.id, creative.email, 'creative');
    await marketer.agent.get(`/api/v1/companies/${company.id}/secrets`).expect(200);
    const create = await marketer.agent
      .post(`/api/v1/companies/${company.id}/secrets`)
      .set('x-csrf-token', marketer.csrf)
      .send({ provider: 'x', label: 'x', value: 'y' });
    expect(errorCode(create)).toBe('FORBIDDEN');
    expect(errorCode(await creative.agent.get(`/api/v1/companies/${company.id}/secrets`))).toBe(
      'FORBIDDEN',
    );
  });

  it('deletes secrets and audits the deletion', async () => {
    const h = { 'x-csrf-token': owner.csrf };
    await owner.agent
      .delete(`/api/v1/companies/${company.id}/secrets/${secretId}`)
      .set(h)
      .expect(204);
    await owner.agent
      .delete(`/api/v1/companies/${company.id}/secrets/${secretId}`)
      .set(h)
      .expect(404);
    const { rowCount } = await pool.query(
      "SELECT 1 FROM audit_events WHERE action = 'secret.delete' AND target_id = $1",
      [secretId],
    );
    expect(rowCount).toBe(1);
  });
});
