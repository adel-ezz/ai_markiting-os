import { generateKeyPairSync, randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import type pg from 'pg';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { LicenseClaims, LicenseStatus } from '@amos/shared';
import { signLicense } from '../src/licensing/license-token.js';
import {
  addMember,
  adminPool,
  createCompany,
  createTestApp,
  errorCode,
  loginUser,
  registerUser,
  type TestUser,
} from './helpers.js';

// Test-only vendor key pair generated per run; the private key never leaves this process.
const vendor = generateKeyPairSync('ed25519');
const DAY = 86_400_000;

function license(over: Partial<LicenseClaims>): string {
  return signLicense(
    {
      licenseId: randomUUID(),
      licensee: 'Licensing Test',
      edition: 'professional',
      maxCompanies: 100_000,
      maxUsers: 1_000_000,
      features: [],
      issuedAt: new Date(Date.now() - 400 * DAY).toISOString(),
      expiresAt: new Date(Date.now() + 365 * DAY).toISOString(),
      ...over,
    },
    vendor.privateKey,
  );
}

const apps: INestApplication[] = [];
/** A separate app instance with this license installed (env is read per app). */
async function appWith(token: string | null, extra: Record<string, string> = {}): Promise<App> {
  const saved = { ...process.env };
  if (token) process.env['AMOS_LICENSE'] = token;
  else delete process.env['AMOS_LICENSE'];
  process.env['AMOS_LICENSE_PUBLIC_KEY'] = vendor.publicKey
    .export({ format: 'der', type: 'spki' })
    .toString('base64');
  Object.assign(process.env, extra);
  try {
    const { app, server } = await createTestApp();
    apps.push(app);
    return server;
  } finally {
    process.env = saved;
  }
}

describe('Phase 14: license enforcement', () => {
  let pool: pg.Pool;
  let dev: App;
  let owner: TestUser;
  let company: { id: string };

  const usage = async () => {
    const r = await pool.query<{ companies: number; seats: number }>(
      'SELECT companies, seats FROM app_license_usage(NULL)',
    );
    return r.rows[0] ?? { companies: 0, seats: 0 };
  };

  beforeAll(async () => {
    pool = adminPool();
    dev = await appWith(null);
    owner = await registerUser(dev, 'lic-owner');
    company = await createCompany(owner, 'Licensed Co');
  });
  afterAll(async () => {
    await Promise.all(apps.map((a) => a.close()));
    await pool.end();
  });

  it('runs unlicensed outside production and reports development mode', async () => {
    const res = await owner.agent.get('/api/v1/license/status').expect(200);
    expect((res.body as LicenseStatus).state).toBe('development');
  });

  it('refuses a new company once the company limit is reached', async () => {
    const { companies } = await usage();
    const server = await appWith(license({ maxCompanies: companies }));
    const u = await loginUser(server, owner.email);
    const res = await u.agent
      .post('/api/v1/companies')
      .set('x-csrf-token', u.csrf)
      .send({ name: 'Over limit', slug: `over-${randomUUID().slice(0, 8)}` })
      .expect(403);
    expect(errorCode(res)).toBe('LICENSE_LIMIT_REACHED');
  });

  it('serialises concurrent creations so the limit cannot be overshot', async () => {
    const { companies } = await usage();
    const server = await appWith(license({ maxCompanies: companies + 1 }));
    const u = await loginUser(server, owner.email);
    const results = await Promise.all(
      Array.from({ length: 5 }, (_, i) =>
        u.agent
          .post('/api/v1/companies')
          .set('x-csrf-token', u.csrf)
          .send({ name: `Race ${String(i)}`, slug: `race-${randomUUID().slice(0, 8)}` }),
      ),
    );
    const created = results.filter((r) => r.status === 201).length;
    // Other test files may add companies meanwhile, so 0 is possible; more than 1 never is.
    expect(created).toBeLessThanOrEqual(1);
    for (const r of results.filter((x) => x.status !== 201))
      expect(errorCode(r)).toBe('LICENSE_LIMIT_REACHED');
  });

  it('counts seats per person: existing members are free, new people need a seat', async () => {
    const newcomer = await registerUser(dev, 'lic-new');
    const { seats } = await usage();
    const server = await appWith(license({ maxUsers: seats }));
    const u = await loginUser(server, owner.email);
    // The owner already holds a seat, so a second company costs no extra seat.
    await createCompany(u, 'Second company');
    const res = await u.agent
      .post(`/api/v1/companies/${company.id}/members`)
      .set('x-csrf-token', u.csrf)
      .send({ email: newcomer.email, role: 'viewer' })
      .expect(403);
    expect(errorCode(res)).toBe('LICENSE_LIMIT_REACHED');
    // With room for one more seat the same request succeeds.
    const roomy = await appWith(license({ maxUsers: seats + 1000 }));
    await addMember(await loginUser(roomy, owner.email), company.id, newcomer.email, 'viewer');
  });

  it('keeps working during the grace period', async () => {
    const server = await appWith(license({ expiresAt: new Date(Date.now() - DAY).toISOString() }));
    const u = await loginUser(server, owner.email);
    expect(
      ((await u.agent.get('/api/v1/license/status').expect(200)).body as LicenseStatus).state,
    ).toBe('grace');
    await createCompany(u, 'In grace');
  });

  it('is read-only after the grace period, but sign-in, reads and emergency stop still work', async () => {
    const server = await appWith(
      license({ expiresAt: new Date(Date.now() - 30 * DAY).toISOString() }),
    );
    const u = await loginUser(server, owner.email); // POST /auth/login is exempt
    await u.agent.get('/api/v1/companies').expect(200);
    await u.agent.get(`/api/v1/companies/${company.id}/campaigns`).expect(200);
    const blocked = await u.agent
      .post('/api/v1/companies')
      .set('x-csrf-token', u.csrf)
      .send({ name: 'Blocked', slug: `blk-${randomUUID().slice(0, 8)}` })
      .expect(423);
    expect(errorCode(blocked)).toBe('LICENSE_READ_ONLY');
    await u.agent
      .post(`/api/v1/companies/${company.id}/spend-controls/emergency-stop`)
      .set('x-csrf-token', u.csrf)
      .send({ reason: 'License expired drill' })
      .expect(200);
    await u.agent.post('/api/v1/auth/logout').set('x-csrf-token', u.csrf).expect(204);
  });

  it('treats a forged or foreign license as invalid and read-only', async () => {
    const foreign = generateKeyPairSync('ed25519');
    const token = signLicense(
      {
        licenseId: randomUUID(),
        licensee: 'Forger',
        edition: 'enterprise',
        maxCompanies: 100_000,
        maxUsers: 1_000_000,
        features: ['real_ai_providers'],
        issuedAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + DAY).toISOString(),
      },
      foreign.privateKey,
    );
    const server = await appWith(token);
    const u = await loginUser(server, owner.email);
    expect(
      ((await u.agent.get('/api/v1/license/status').expect(200)).body as LicenseStatus).state,
    ).toBe('invalid');
    expect(
      errorCode(
        await u.agent
          .post('/api/v1/companies')
          .set('x-csrf-token', u.csrf)
          .send({ name: 'Forged', slug: `frg-${randomUUID().slice(0, 8)}` }),
      ),
    ).toBe('LICENSE_READ_ONLY');
  });

  it('requires the real_ai_providers feature to select a real AI provider', async () => {
    const extra = { AI_PROVIDERS: 'openai', AI_MODELS_OPENAI: 'fixture-model:150:600:128000' };
    const without = await loginUser(await appWith(license({ features: [] }), extra), owner.email);
    const body = { provider: 'openai', model: 'fixture-model', credentialSecretId: null };
    const res = await without.agent
      .put(`/api/v1/companies/${company.id}/ai/settings`)
      .set('x-csrf-token', without.csrf)
      .send(body);
    expect(errorCode(res)).toBe('LICENSE_LIMIT_REACHED');
    // With the feature, the request passes the license check and reaches credential validation.
    const withFeature = await loginUser(
      await appWith(license({ features: ['real_ai_providers'] }), extra),
      owner.email,
    );
    const res2 = await withFeature.agent
      .put(`/api/v1/companies/${company.id}/ai/settings`)
      .set('x-csrf-token', withFeature.csrf)
      .send(body);
    expect(errorCode(res2)).toBe('VALIDATION_FAILED');
  });

  it('shows licensee, limits and usage to platform admins only', async () => {
    const server = await appWith(license({ licensee: 'Visible Licensee' }));
    const plain = await loginUser(server, owner.email);
    expect(errorCode(await plain.agent.get('/api/v1/license').expect(403))).toBe('FORBIDDEN');
    const status = (await plain.agent.get('/api/v1/license/status').expect(200)).body as Record<
      string,
      unknown
    >;
    expect(status).not.toHaveProperty('licensee');
    expect(status).not.toHaveProperty('usage');

    const adminUser = await registerUser(server, 'lic-admin');
    await pool.query('UPDATE users SET is_platform_admin = true WHERE id = $1', [adminUser.id]);
    const admin = await loginUser(server, adminUser.email);
    const full = (await admin.agent.get('/api/v1/license').expect(200)).body as LicenseStatus;
    expect(full.licensee).toBe('Visible Licensee');
    expect(full.usage?.companies).toBeGreaterThan(0);
    expect(full.usage?.users).toBeGreaterThan(0);
  });

  it('never lets the application role read other tenants through the usage function', async () => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SET LOCAL ROLE amos_app');
      expect((await client.query('SELECT count(*)::int AS n FROM companies')).rows[0]).toEqual({
        n: 0,
      });
      const r = await client.query('SELECT * FROM app_license_usage(NULL)');
      expect(Object.keys(r.rows[0] as object).sort()).toEqual([
        'companies',
        'seats',
        'user_has_seat',
      ]);
      await client.query('ROLLBACK');
    } finally {
      client.release();
    }
  });
});
