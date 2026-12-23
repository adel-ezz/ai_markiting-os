import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import type pg from 'pg';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addMember,
  adminPool,
  createCompany,
  createTestApp,
  errorCode,
  registerUser,
  type TestUser,
} from './helpers.js';

const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from('synthetic-test-image-bytes'),
]);
const PDF = Buffer.from('%PDF-1.7\n% synthetic test document\n');
const EICAR = Buffer.from('X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*');

interface AssetView {
  id: string;
  filename: string;
  mimeType: string;
  category: string;
  scanStatus: string;
  storageKey?: string;
}

describe('Phase 03: secure asset library', () => {
  let app: INestApplication;
  let server: App;
  let pool: pg.Pool;
  let owner: TestUser, viewer: TestUser, outsider: TestUser;
  let A: { id: string };
  const url = () => `/api/v1/companies/${A.id}/assets`;
  const upload = (u: TestUser, data: Buffer, filename: string, companyId = A.id) =>
    u.agent
      .post(`/api/v1/companies/${companyId}/assets`)
      .set('x-csrf-token', u.csrf)
      .attach('file', data, { filename, contentType: 'image/png' })
      .field('tags', 'launch, hero');

  beforeAll(async () => {
    ({ app, server } = await createTestApp());
    pool = adminPool();
    owner = await registerUser(server, 'as-owner');
    viewer = await registerUser(server, 'as-viewer');
    outsider = await registerUser(server, 'as-outsider');
    A = await createCompany(owner, 'Assets Co');
    await addMember(owner, A.id, viewer.email, 'viewer');
  });
  afterAll(async () => {
    await app.close();
    await pool.end();
  });

  it('accepts allow-listed types by content, sanitises names and never exposes storage keys', async () => {
    const res = await upload(owner, PNG, '../../etc/evil<script>.exe').expect(201);
    const asset = res.body as AssetView;
    expect(asset).toMatchObject({
      mimeType: 'image/png',
      category: 'image',
      scanStatus: 'unscanned',
    });
    expect(asset.filename).toBe('evilscript.png');
    expect(asset.storageKey).toBeUndefined();
    const pdf = (await upload(owner, PDF, 'brief.pdf').expect(201)).body as AssetView;
    expect(pdf.mimeType).toBe('application/pdf');

    const download = await viewer.agent.get(`${url()}/${asset.id}/content`).expect(200);
    expect(download.headers['content-type']).toBe('image/png');
    expect(download.headers['x-content-type-options']).toBe('nosniff');
    expect(download.headers['content-security-policy']).toContain('sandbox');
    expect(download.headers['content-disposition']).toMatch(/^attachment;/);
    const inlinePdf = await viewer.agent.get(`${url()}/${pdf.id}/content?inline=1`).expect(200);
    expect(inlinePdf.headers['content-disposition']).toMatch(/^attachment;/);

    const { rows } = await pool.query<{ storage_key: string }>(
      'SELECT storage_key FROM assets WHERE id = $1',
      [asset.id],
    );
    const path = resolve(process.env['ASSET_STORAGE_DIR'] ?? '', rows[0]?.storage_key ?? '');
    expect(existsSync(path)).toBe(true);
    await owner.agent.delete(`${url()}/${asset.id}`).set('x-csrf-token', owner.csrf).expect(204);
    expect(existsSync(path)).toBe(false);
  });

  it('rejects active content, unknown types, spoofed extensions, malware and oversize files', async () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"></svg>');
    expect(errorCode(await upload(owner, svg, 'logo.png'))).toBe('UNSUPPORTED_MEDIA_TYPE');
    expect(errorCode(await upload(owner, Buffer.from('<html><script>x</script>'), 'a.jpg'))).toBe(
      'UNSUPPORTED_MEDIA_TYPE',
    );
    expect(errorCode(await upload(owner, Buffer.from('MZ\x90\x00 executable'), 'photo.png'))).toBe(
      'UNSUPPORTED_MEDIA_TYPE',
    );
    expect(errorCode(await upload(owner, Buffer.concat([PNG, EICAR]), 'x.png'))).toBe(
      'FILE_REJECTED',
    );
    const big = Buffer.concat([PNG, Buffer.alloc(250_000)]);
    expect((await upload(owner, big, 'big.png')).status).toBe(413);
    const audit = await pool.query(
      "SELECT 1 FROM audit_events WHERE company_id = $1 AND action = 'asset.rejected_malware'",
      [A.id],
    );
    expect(audit.rowCount).toBe(1);
  });

  it('enforces permissions, CSRF, quota and tenant isolation', async () => {
    expect(errorCode(await upload(viewer, PNG, 'v.png'))).toBe('FORBIDDEN');
    expect((await owner.agent.post(url()).attach('file', PNG, 'nocsrf.png')).status).toBe(403);
    const mine = (await upload(owner, PNG, 'mine.png').expect(201)).body as AssetView;
    expect(errorCode(await outsider.agent.get(`${url()}/${mine.id}/content`))).toBe(
      'TENANT_ACCESS_DENIED',
    );
    const B = await createCompany(outsider, 'Other assets');
    expect(
      errorCode(await outsider.agent.get(`/api/v1/companies/${B.id}/assets/${mine.id}/content`)),
    ).toBe('NOT_FOUND');
    // Quota is 1 MiB in tests: five ~190 KB uploads fit, the sixth does not.
    const chunk = Buffer.concat([PNG, Buffer.alloc(190_000)]);
    const results = await Promise.all(
      Array.from({ length: 7 }, (_, i) => upload(outsider, chunk, `q${i}.png`, B.id)),
    );
    expect(results.filter((r) => r.status === 201).length).toBe(5);
    expect(results.filter((r) => r.status === 413)).toHaveLength(2);
  });
});
