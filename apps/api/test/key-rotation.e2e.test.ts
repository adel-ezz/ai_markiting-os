import type { INestApplication } from '@nestjs/common';
import type pg from 'pg';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { afterAll, describe, expect, it } from 'vitest';
import type { MfaSetupResponse } from '@amos/shared';
import { requestMeta } from '../src/common/http/request-meta.js';
import { KeyRotationService } from '../src/security/key-rotation.service.js';
import { base32Decode, hotp, totpStep } from '../src/security/totp.js';
import { SecretsService } from '../src/secrets/secrets.service.js';
import {
  adminPool,
  createCompany,
  createTestApp,
  PASSWORD,
  registerUser,
  type TestUser,
} from './helpers.js';

/**
 * PP-09 rotation drill: data sealed under key v1 is re-wrapped to v2, stays readable, and the old
 * key can then be retired. Rows left on v1 become unreadable once v1 is removed — which is why the
 * CLI refuses to report success while `remaining` > 0. Scoped to this test's tenant and user.
 */
const K1 = `1:${Buffer.alloc(32, 7).toString('base64')}`; // same as vitest.config.ts
const K2 = `2:${Buffer.alloc(32, 21).toString('base64')}`;

describe('Master-key rotation drill', () => {
  const apps: INestApplication[] = [];
  const pool: pg.Pool = adminPool();
  const boot = async (keys: string, active?: string) => {
    process.env.AMOS_ENCRYPTION_KEYS = keys;
    if (active) process.env.AMOS_ENCRYPTION_ACTIVE_KEY_VERSION = active;
    else delete process.env.AMOS_ENCRYPTION_ACTIVE_KEY_VERSION;
    const created = await createTestApp();
    apps.push(created.app);
    return created;
  };
  const meta = requestMeta({ headers: {}, ip: '127.0.0.1', get: () => undefined } as never);

  afterAll(async () => {
    for (const a of apps) await a.close();
    await pool.end();
  });

  it('re-wraps secrets, PII and TOTP keys, then survives retiring the old key', async () => {
    // --- v1 only: create sealed data of every kind this tenant/user owns.
    const v1 = await boot(K1);
    const owner: TestUser = await registerUser(v1.server, 'rot-owner');
    const company = await createCompany(owner, 'Rotation Co');
    const post = (server: App, u: TestUser, path: string, body: object) =>
      request(server).post(path).set('cookie', cookieOf(u)).set('x-csrf-token', u.csrf).send(body);
    const secretId = (
      (
        await post(v1.server, owner, `/api/v1/companies/${company.id}/secrets`, {
          provider: 'openai',
          label: 'key',
          value: 'sk-rotation-drill',
        }).expect(201)
      ).body as { id: string }
    ).id;
    await post(v1.server, owner, `/api/v1/companies/${company.id}/crm/leads`, {
      contact: { name: 'Rot Lead', email: 'lead@example.test' },
    }).expect(201);
    const setup = (await post(v1.server, owner, '/api/v1/auth/mfa/setup', {}).expect(201))
      .body as MfaSetupResponse;
    await post(v1.server, owner, '/api/v1/auth/mfa/enable', {
      code: hotp(base32Decode(setup.secret), totpStep()),
    }).expect(201);

    // A second tenant's secret that is deliberately NOT rotated (shows why `remaining` matters).
    const other: TestUser = await registerUser(v1.server, 'rot-other');
    const otherCo = await createCompany(other, 'Unrotated Co');
    const otherSecret = (
      (
        await post(v1.server, other, `/api/v1/companies/${otherCo.id}/secrets`, {
          provider: 'openai',
          label: 'key',
          value: 'sk-unrotated',
        }).expect(201)
      ).body as { id: string }
    ).id;

    // --- v1 + v2, active v2: rotate this tenant and user.
    const v2 = await boot(`${K1},${K2}`, '2');
    const report = await v2.app
      .get(KeyRotationService)
      .rotate({ companyIds: [company.id], userIds: [owner.id] });
    expect(report.activeKeyVersion).toBe(2);
    expect(report.rewrapped).toMatchObject({ secrets: 1, 'leads.pii': 1, 'users.mfa': 1 });
    expect(Object.values(report.remaining).every((n) => n === 0)).toBe(true);
    const again = await v2.app
      .get(KeyRotationService)
      .rotate({ companyIds: [company.id], userIds: [owner.id] });
    expect(Object.values(again.rewrapped).every((n) => n === 0)).toBe(true); // idempotent
    const { rows } = await pool.query<{ v: number }>(
      'SELECT key_version v FROM secrets WHERE id=$1',
      [secretId],
    );
    expect(rows[0]?.v).toBe(2);

    // --- v2 only: the old key is retired.
    const v3 = await boot(K2, '2');
    const secretsSvc = v3.app.get(SecretsService);
    expect(await secretsSvc.reveal(company.id, secretId, 'drill', meta, owner.id)).toBe(
      'sk-rotation-drill',
    );
    await expect(
      secretsSvc.reveal(otherCo.id, otherSecret, 'drill', meta, other.id),
    ).rejects.toMatchObject({ code: 'SECRET_VAULT_NOT_CONFIGURED' });
    // TOTP login still works with the re-wrapped secret.
    const agent = request.agent(v3.server);
    const challenge = (
      await agent
        .post('/api/v1/auth/login')
        .send({ email: owner.email, password: PASSWORD })
        .expect(200)
    ).body as { mfaRequired: boolean; mfaToken: string };
    expect(challenge.mfaRequired).toBe(true);
    // Same 30 s window as enable would be rejected as a replay: use the next step.
    await agent
      .post('/api/v1/auth/mfa/verify')
      .send({
        mfaToken: challenge.mfaToken,
        code: hotp(base32Decode(setup.secret), totpStep() + 1),
      })
      .expect(200);
    const leads = await agent.get(`/api/v1/companies/${company.id}/crm/leads`).expect(200);
    expect(JSON.stringify(leads.body)).toContain('lead@example.test');

    process.env.AMOS_ENCRYPTION_KEYS = K1;
    delete process.env.AMOS_ENCRYPTION_ACTIVE_KEY_VERSION;
  });
});

function cookieOf(u: TestUser): string {
  const jar = (
    u.agent as unknown as { jar: { getCookies(o: object): { toValueString(): string }[] } }
  ).jar;
  return jar
    .getCookies({ domain: '127.0.0.1', path: '/', secure: false, script: false })
    .map((c) => c.toValueString())
    .join('; ');
}
