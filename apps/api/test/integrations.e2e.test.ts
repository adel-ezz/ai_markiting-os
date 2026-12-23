import type { INestApplication } from '@nestjs/common';
import type pg from 'pg';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AdConnectionView, AdInsightRow } from '@amos/shared';
import { AdPlatformRegistry } from '../src/integrations/adapters/ad-platform.registry.js';
import {
  addMember,
  adminPool,
  createCompany,
  createTestApp,
  errorCode,
  registerUser,
  type TestUser,
} from './helpers.js';

const path = (url: string) => {
  const u = new URL(url);
  return `${u.pathname}${u.search}`;
};

describe('Phase 07: ad platform integrations (mock adapters)', () => {
  let app: INestApplication;
  let server: App;
  let pool: pg.Pool;
  let registry: AdPlatformRegistry;
  let owner: TestUser, manager: TestUser, marketer: TestUser, outsider: TestUser;
  let A: { id: string }, B: { id: string };
  const base = (c = A) => `/api/v1/companies/${c.id}/integrations`;
  const post = (u: TestUser, p: string, body: object = {}) =>
    u.agent.post(p).set('x-csrf-token', u.csrf).send(body);

  async function startConnect(u: TestUser, platform = 'meta', company = A) {
    const res = await post(u, `${base(company)}/${platform}/connect`).expect(200);
    return new URL((res.body as { authorizeUrl: string }).authorizeUrl);
  }
  /** Runs the mock consent screen and returns the callback URL it redirects to. */
  async function consent(u: TestUser, authorizeUrl: URL, deny = false) {
    if (deny) authorizeUrl.searchParams.set('deny', '1');
    const res = await u.agent.get(path(authorizeUrl.toString())).expect(302);
    return new URL(res.headers.location as string);
  }
  async function callback(u: TestUser, cb: URL) {
    const res = await u.agent.get(path(cb.toString())).expect(302);
    return res.headers.location as string;
  }
  async function connect(u: TestUser, platform = 'meta', company = A) {
    return callback(u, await consent(u, await startConnect(u, platform, company)));
  }
  async function connections(u: TestUser, company = A) {
    return (
      (await u.agent.get(`${base(company)}/connections`).expect(200)).body as {
        data: AdConnectionView[];
      }
    ).data;
  }

  beforeAll(async () => {
    ({ app, server } = await createTestApp());
    pool = adminPool();
    registry = app.get(AdPlatformRegistry);
    owner = await registerUser(server, 'ad-owner');
    manager = await registerUser(server, 'ad-manager');
    marketer = await registerUser(server, 'ad-marketer');
    outsider = await registerUser(server, 'ad-outsider');
    A = await createCompany(owner, 'Ads Co');
    B = await createCompany(outsider, 'Other Co');
    await addMember(owner, A.id, manager.email, 'marketing_manager');
    await addMember(owner, A.id, marketer.email, 'marketer');
  });
  afterAll(async () => {
    await pool.end();
    await app.close();
  });

  it('lists the four platforms, all labelled mock', async () => {
    const res = await marketer.agent.get(`${base()}/platforms`).expect(200);
    const data = (res.body as { data: { platform: string; mode: string }[] }).data;
    expect(data.map((d) => d.platform).sort()).toEqual(['google', 'meta', 'snapchat', 'tiktok']);
    expect(data.every((d) => d.mode === 'mock')).toBe(true);
  });

  it('builds an authorization URL with PKCE S256 and a company-bound state', async () => {
    const url = await startConnect(owner);
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('code_challenge')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(url.searchParams.get('state')?.startsWith(`${A.id}.`)).toBe(true);
    expect(url.searchParams.get('redirect_uri')).toBe(registry.redirectUri);
    // Only the hash of the state is stored, and the verifier is encrypted.
    const state = url.searchParams.get('state') ?? '';
    const rows = await pool.query(
      `select state_hash, verifier_ciphertext from oauth_states where company_id = $1`,
      [A.id],
    );
    const dump = JSON.stringify(rows.rows);
    expect(dump).not.toContain(state.split('.')[1]);
  });

  it('requires integrations:manage to connect', async () => {
    expect(errorCode(await post(marketer, `${base()}/meta/connect`))).toBe('FORBIDDEN');
    expect(errorCode(await post(owner, `${base()}/myspace/connect`))).toBe('VALIDATION_FAILED');
    expect(errorCode(await post(outsider, `${base()}/meta/connect`))).toBe('TENANT_ACCESS_DENIED');
  });

  it('completes the flow and stores only encrypted tokens', async () => {
    const location = await connect(owner);
    expect(location).toContain(`/#/c/${A.id}/integrations/connected`);
    const list = await connections(owner);
    const meta = list.filter((c) => c.platform === 'meta');
    expect(meta.length).toBeGreaterThan(0);
    expect(meta.every((c) => c.mode === 'mock' && c.status === 'active')).toBe(true);
    const raw = await pool.query(`select * from ad_connections where company_id = $1`, [A.id]);
    const dump = JSON.stringify(raw.rows);
    expect(dump).not.toMatch(/mock_at_|mock_rt_|access_token|refresh_token/i);
    expect(JSON.stringify(list)).not.toMatch(/token_ciphertext|wrapped/i);
  });

  it('rejects state replay, foreign users and redirect tampering', async () => {
    const cb = await consent(owner, await startConnect(owner, 'tiktok'));
    // Another member of the same company cannot complete someone else's authorization.
    expect(await callback(manager, cb)).toMatch(/\/#\/$/);
    // The rightful user can, once (the earlier attempt did not consume it: user mismatch).
    expect(await callback(owner, cb)).toContain('/integrations/connected');
    expect(await callback(owner, cb)).toMatch(/\/#\/$/);

    // A forged state for a company the user does not belong to never reaches that company.
    const forged = new URL(cb);
    forged.searchParams.set('state', `${B.id}.${'a'.repeat(43)}`);
    expect(await callback(owner, forged)).toMatch(/\/#\/$/);
    forged.searchParams.set('state', 'garbage');
    expect(await callback(owner, forged)).toMatch(/\/#\/$/);

    // The mock consent screen refuses any redirect URI except the registered one.
    const url = await startConnect(owner, 'snapchat');
    url.searchParams.set('redirect_uri', 'https://evil.example/cb');
    expect(errorCode(await owner.agent.get(path(url.toString())))).toBe('VALIDATION_FAILED');
  });

  it('rejects expired state, denied consent and a PKCE mismatch', async () => {
    const cb = await consent(owner, await startConnect(owner, 'google'));
    await pool.query(
      `update oauth_states set expires_at = now() - interval '1 minute' where consumed_at is null`,
    );
    expect(await callback(owner, cb)).toMatch(/\/#\/$/);

    const denied = await consent(owner, await startConnect(owner, 'google'), true);
    expect(await callback(owner, denied)).toContain('/integrations/denied');

    // A code issued for a different challenge fails the token exchange.
    const url = await startConnect(owner, 'google');
    url.searchParams.set('code_challenge', 'B'.repeat(43));
    const bad = await consent(owner, url);
    expect(await callback(owner, bad)).toContain('/integrations/failed');
    expect((await connections(owner)).some((c) => c.platform === 'google')).toBe(false);
  });

  it('syncs labelled synthetic insights and isolates them per company', async () => {
    const [conn] = (await connections(owner)).filter((c) => c.platform === 'meta');
    if (!conn) throw new Error('no connection');
    const range = { from: '2026-11-01', to: '2026-11-07' };
    expect(errorCode(await post(marketer, `${base()}/connections/${conn.id}/sync`, range))).toBe(
      'FORBIDDEN',
    );
    expect(
      errorCode(
        await post(owner, `${base()}/connections/${conn.id}/sync`, {
          from: '2026-01-01',
          to: '2026-12-01',
        }),
      ),
    ).toBe('VALIDATION_FAILED');
    const sync = await post(owner, `${base()}/connections/${conn.id}/sync`, range).expect(200);
    expect((sync.body as { rows: number }).rows).toBeGreaterThan(0);
    // Idempotent: a second sync updates, it does not duplicate.
    await post(owner, `${base()}/connections/${conn.id}/sync`, range).expect(200);

    const rows = (
      (await marketer.agent.get(`${base()}/insights?from=2026-11-01&to=2026-11-07`).expect(200))
        .body as { data: AdInsightRow[] }
    ).data;
    expect(rows.length).toBe((sync.body as { rows: number }).rows);
    expect(rows.every((r) => r.mock)).toBe(true);
    expect(new Set(rows.map((r) => r.objective)).size).toBeGreaterThan(1);

    // Company B sees nothing, and cannot act on A's connection id.
    await connect(outsider, 'meta', B);
    const other = (
      (await outsider.agent.get(`${base(B)}/insights?from=2026-11-01&to=2026-11-07`).expect(200))
        .body as { data: AdInsightRow[] }
    ).data;
    expect(other).toEqual([]);
    expect(errorCode(await post(outsider, `${base(B)}/connections/${conn.id}/sync`, range))).toBe(
      'NOT_FOUND',
    );
  });

  it('routes platform writes through approval; budgets need spend:approve', async () => {
    const [conn] = (await connections(owner)).filter((c) => c.platform === 'meta');
    if (!conn) throw new Error('no connection');
    const url = `${base()}/connections/${conn.id}/actions`;
    const paused = await post(marketer, url, {
      action: 'set_status',
      campaignId: 'cmp-1',
      status: 'paused',
    }).expect(202);
    expect((paused.body as { status: string }).status).toBe('approval_required');
    // A marketer has no spend authority, so cannot even request a budget change.
    expect(
      errorCode(
        await post(marketer, url, {
          action: 'set_daily_budget',
          campaignId: 'cmp-1',
          dailyBudget: 50,
        }),
      ),
    ).toBe('FORBIDDEN');
    expect(
      errorCode(
        await post(marketer, url, {
          action: 'set_daily_budget',
          campaignId: 'cmp-1',
          dailyBudget: -5,
        }),
      ),
    ).toBe('VALIDATION_FAILED');
    const budget = await post(manager, url, {
      action: 'set_daily_budget',
      campaignId: 'cmp-1',
      dailyBudget: 50,
    }).expect(202);

    // Nothing was applied yet.
    const before = await pool.query<{ n: number }>(
      `select count(*)::int as n from audit_events where company_id = $1 and action = 'integration.write'`,
      [A.id],
    );
    expect(before.rows[0]?.n).toBe(0);

    // Phase 08: platform budget changes pass the company's spend controls.
    await owner.agent
      .put(`/api/v1/companies/${A.id}/spend-controls`)
      .set('x-csrf-token', owner.csrf)
      .send({
        currency: 'USD',
        committedBudgetLimit: 1000,
        maxDailyBudget: 100,
        requireSeparateApprover: false,
        version: 0,
      })
      .expect(200);
    const decide = (u: TestUser, id: string) =>
      post(u, `/api/v1/companies/${A.id}/approvals/${id}/decision`, { decision: 'approve' });
    const ok = (await decide(owner, (budget.body as { approvalId: string }).approvalId).expect(201))
      .body as {
      status: string;
      outcome: { output: { applied: boolean; mode: string } };
    };
    expect(ok.status).toBe('executed');
    expect(ok.outcome.output).toMatchObject({ applied: true, mode: 'mock' });
    // Exactly once.
    expect(errorCode(await decide(owner, (budget.body as { approvalId: string }).approvalId))).toBe(
      'APPROVAL_NOT_PENDING',
    );
    await decide(owner, (paused.body as { approvalId: string }).approvalId).expect(201);
    const after = await pool.query(
      `select metadata from audit_events where company_id = $1 and action = 'integration.write'`,
      [A.id],
    );
    expect(after.rows.length).toBe(2);
  });

  it('refreshes an expired access token and re-encrypts it', async () => {
    const [conn] = (await connections(owner)).filter((c) => c.platform === 'meta');
    if (!conn) throw new Error('no connection');
    const before = await pool.query<{ token_ciphertext: Buffer }>(
      `select token_ciphertext from ad_connections where id = $1`,
      [conn.id],
    );
    await pool.query(
      `update ad_connections set token_expires_at = now() - interval '1 hour' where id = $1`,
      [conn.id],
    );
    await post(owner, `${base()}/connections/${conn.id}/sync`, {
      from: '2026-11-01',
      to: '2026-11-01',
    }).expect(200);
    const after = await pool.query<{ token_ciphertext: Buffer; fresh: boolean }>(
      `select token_ciphertext, token_expires_at > now() as fresh from ad_connections where id = $1`,
      [conn.id],
    );
    expect(after.rows[0]?.fresh).toBe(true);
    expect(
      Buffer.compare(
        after.rows[0]?.token_ciphertext ?? Buffer.alloc(0),
        before.rows[0]?.token_ciphertext ?? Buffer.alloc(0),
      ),
    ).not.toBe(0);
  });

  it('disconnect destroys the tokens and blocks further use', async () => {
    const [conn] = (await connections(owner)).filter((c) => c.platform === 'tiktok');
    if (!conn) throw new Error('no connection');
    await owner.agent
      .delete(`${base()}/connections/${conn.id}`)
      .set('x-csrf-token', owner.csrf)
      .expect(204);
    const raw = await pool.query(
      `select status, length(token_ciphertext) as n from ad_connections where id = $1`,
      [conn.id],
    );
    expect(raw.rows[0]).toEqual({ status: 'revoked', n: 0 });
    expect(
      errorCode(
        await post(owner, `${base()}/connections/${conn.id}/sync`, {
          from: '2026-11-01',
          to: '2026-11-02',
        }),
      ),
    ).toBe('CONFLICT');
  });
});
