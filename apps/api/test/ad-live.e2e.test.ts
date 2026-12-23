/**
 * Phase 15: ad structure, settings, ad set / ad creation through approval, lead import into the
 * CRM, scheduled sync, developer-app administration, and the live adapter path driven through
 * the real HTTP API against a stubbed platform (no network, no real account).
 */
import type { INestApplication } from '@nestjs/common';
import type pg from 'pg';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AdAppView, AdConnectionView, AdEntityView, ResourceRecord } from '@amos/shared';
import { AdAppsService } from '../src/integrations/ad-apps.service.js';
import { AdPlatformRegistry } from '../src/integrations/adapters/ad-platform.registry.js';
import type { FetchLike } from '../src/integrations/http/ad-http.js';
import { JobsService } from '../src/jobs/jobs.service.js';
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

describe('Phase 15: ad management, leads and live adapters', () => {
  let app: INestApplication;
  let server: App;
  let pool: pg.Pool;
  let owner: TestUser, marketer: TestUser, analyst: TestUser, admin: TestUser, outsider: TestUser;
  let A: { id: string }, B: { id: string };
  let conn: AdConnectionView;
  const base = (c = A) => `/api/v1/companies/${c.id}/integrations`;
  const post = (u: TestUser, p: string, body: object = {}) =>
    u.agent.post(p).set('x-csrf-token', u.csrf).send(body);
  const put = (u: TestUser, p: string, body: object = {}) =>
    u.agent.put(p).set('x-csrf-token', u.csrf).send(body);
  const decide = (u: TestUser, id: string) =>
    post(u, `/api/v1/companies/${A.id}/approvals/${id}/decision`, { decision: 'approve' });
  async function connections(u: TestUser, company = A) {
    return (
      (await u.agent.get(`${base(company)}/connections`).expect(200)).body as {
        data: AdConnectionView[];
      }
    ).data;
  }
  async function structure(u: TestUser, id: string) {
    return (
      (await u.agent.get(`${base()}/connections/${id}/structure`).expect(200)).body as {
        data: AdEntityView[];
      }
    ).data;
  }

  beforeAll(async () => {
    ({ app, server } = await createTestApp());
    pool = adminPool();
    owner = await registerUser(server, 'p15-owner');
    marketer = await registerUser(server, 'p15-marketer');
    analyst = await registerUser(server, 'p15-analyst');
    admin = await registerUser(server, 'p15-admin');
    outsider = await registerUser(server, 'p15-outsider');
    await pool.query('UPDATE users SET is_platform_admin = true WHERE id = $1', [admin.id]);
    A = await createCompany(owner, 'P15 Co');
    B = await createCompany(outsider, 'P15 Other');
    await addMember(owner, A.id, marketer.email, 'marketer');
    await addMember(owner, A.id, analyst.email, 'analyst');
    await put(owner, `/api/v1/companies/${A.id}/spend-controls`, {
      currency: 'USD',
      committedBudgetLimit: 1000,
      maxDailyBudget: 100,
      requireSeparateApprover: false,
      version: 0,
    }).expect(200);
    // Mock connection (the default when no developer app is enabled).
    const start = await post(owner, `${base()}/snapchat/connect`).expect(200);
    const consent = await owner.agent
      .get(path((start.body as { authorizeUrl: string }).authorizeUrl))
      .expect(302);
    await owner.agent.get(path(consent.headers.location as string)).expect(302);
    const found = (await connections(owner)).find((c) => c.platform === 'snapchat');
    if (!found) throw new Error('no connection');
    conn = found;
  });
  afterAll(async () => {
    await pool.end();
    await app.close();
  });

  it('shows the campaign → ad set → ad tree; isolated per company', async () => {
    const tree = await structure(analyst, conn.id);
    expect(tree.some((e) => e.level === 'campaign')).toBe(true);
    const adSet = tree.find((e) => e.level === 'ad_set');
    expect(tree.find((e) => e.id === adSet?.parentId)?.level).toBe('campaign');
    expect(tree.some((e) => e.level === 'ad' && e.parentId === adSet?.id)).toBe(true);
    const other = await outsider.agent.get(`${base(B)}/connections/${conn.id}/structure`);
    expect(errorCode(other)).toBe('NOT_FOUND');
    expect(errorCode(await outsider.agent.get(`${base()}/connections/${conn.id}/structure`))).toBe(
      'TENANT_ACCESS_DENIED',
    );
  });

  it('pauses an ad set through approval', async () => {
    const adSet = (await structure(owner, conn.id)).find(
      (e) => e.level === 'ad_set' && e.status === 'active',
    );
    if (!adSet) throw new Error('no ad set');
    const res = await post(marketer, `${base()}/connections/${conn.id}/actions`, {
      action: 'set_status',
      level: 'ad_set',
      campaignId: adSet.id,
      status: 'paused',
    }).expect(202);
    expect((res.body as { status: string }).status).toBe('approval_required');
    expect((await structure(owner, conn.id)).find((e) => e.id === adSet.id)?.status).toBe('active');
    await decide(owner, (res.body as { approvalId: string }).approvalId).expect(201);
    expect((await structure(owner, conn.id)).find((e) => e.id === adSet.id)?.status).toBe('paused');
  });

  it('updates connection settings with validation and audit', async () => {
    const url = `${base()}/connections/${conn.id}/settings`;
    expect(errorCode(await put(marketer, url, { autoSync: false }))).toBe('FORBIDDEN');
    expect(errorCode(await put(owner, url, { identityId: 'x"; drop' }))).toBe('VALIDATION_FAILED');
    const res = await put(owner, url, { identityId: 'profile_1', autoSync: false }).expect(200);
    expect(res.body as AdConnectionView).toMatchObject({
      identityId: 'profile_1',
      autoSync: false,
    });
    const jobs = await pool.query(
      `select 1 from scheduled_jobs where target_id = $1 and kind = 'ad_sync'`,
      [conn.id],
    );
    expect(jobs.rows).toHaveLength(0); // auto-sync off cancels the scheduled sync
    await put(owner, url, { autoSync: true }).expect(200);
    const audit = await pool.query(
      `select 1 from audit_events where company_id = $1 and action = 'integration.settings'`,
      [A.id],
    );
    expect(audit.rows.length).toBe(2);
  });

  it('creates a paused ad set only after approval by someone with spend authority', async () => {
    const campaign = (await structure(owner, conn.id)).find((e) => e.level === 'campaign');
    const body = {
      campaignId: campaign?.id,
      name: 'Gulf 25-44',
      dailyBudget: 40,
      optimizationGoal: 'link_clicks',
      countries: ['SA', 'AE'],
      ageMin: 25,
      ageMax: 44,
    };
    const url = `${base()}/connections/${conn.id}/ad-sets`;
    expect(errorCode(await post(owner, url, { ...body, countries: ['sa'] }))).toBe(
      'VALIDATION_FAILED',
    );
    expect(errorCode(await post(owner, url, { ...body, ageMin: 50, ageMax: 20 }))).toBe(
      'VALIDATION_FAILED',
    );
    // Creating an ad set commits budget, so requesting it needs spend:approve (a marketer lacks it).
    expect(errorCode(await post(marketer, url, body))).toBe('FORBIDDEN');
    const req = await post(owner, url, body).expect(202);
    const approvalId = (req.body as { approvalId: string }).approvalId;
    const ok = (await decide(owner, approvalId).expect(201)).body as {
      outcome: { output: { externalId: string } };
    };
    const created = (await structure(owner, conn.id)).find(
      (e) => e.id === ok.outcome.output.externalId,
    );
    expect(created).toMatchObject({ level: 'ad_set', status: 'paused', name: 'Gulf 25-44' });
    expect(errorCode(await decide(owner, approvalId))).toBe('APPROVAL_NOT_PENDING');
  });

  it('creates a paused ad only from an approved, QC-passed creative with an image', async () => {
    const r = `/api/v1/companies/${A.id}`;
    const set = (
      await post(owner, `${r}/creative/copy/generate`, {
        name: 'Ad copy',
        channel: 'instagram',
        format: 'caption',
        brief: 'Winter coats for families',
        variants: 1,
      }).expect(201)
    ).body as ResourceRecord;
    const img = (
      (await post(owner, `${r}/creative/images/generate`, { prompt: 'Coat' }).expect(201)).body as {
        assets: { id: string }[];
      }
    ).assets[0];
    const creative = (
      await post(owner, `${r}/creative/creatives/compose`, {
        name: 'Coat ad',
        copySetId: set.id,
        variantIndex: 0,
        imageAssetId: img?.id,
      }).expect(201)
    ).body as ResourceRecord;
    const adSet = (await structure(owner, conn.id)).find((e) => e.level === 'ad_set');
    const body = {
      adSetId: adSet?.id,
      name: 'Coat ad',
      creativeId: creative.id,
      headline: 'Warm winter',
      linkUrl: 'https://shop.example.test/coats',
      callToAction: 'SHOP_NOW',
    };
    const url = `${base()}/connections/${conn.id}/ads`;
    expect(errorCode(await post(marketer, url, body))).toBe('CREATIVE_NOT_APPROVED');
    expect(errorCode(await post(marketer, url, { ...body, linkUrl: 'http://x.test/' }))).toBe(
      'VALIDATION_FAILED',
    );
    const patch = (status: string, version: number) =>
      owner.agent
        .patch(`${r}/resources/creative/${creative.id}`)
        .set('x-csrf-token', owner.csrf)
        .send({ status, version });
    const inReview = (await patch('in_review', 1).expect(200)).body as ResourceRecord;
    await post(owner, `${r}/creative/creatives/${creative.id}/qc`, {
      manual: {
        rightsCleared: true,
        claimsVerified: true,
        previewedOnPlacement: true,
        targetingAppropriate: true,
      },
    }).expect(201);
    await patch('approved', inReview.version).expect(200);

    const req = await post(marketer, url, body).expect(202);
    const ok = (await decide(owner, (req.body as { approvalId: string }).approvalId).expect(201))
      .body as { outcome: { output: { externalId: string } } };
    expect(
      (await structure(owner, conn.id)).find((e) => e.id === ok.outcome.output.externalId),
    ).toMatchObject({ level: 'ad', status: 'paused', parentId: adSet?.id });
  });

  it('imports lead-form submissions into the CRM, labelled and deduplicated', async () => {
    const url = `${base()}/connections/${conn.id}/leads/sync`;
    expect(errorCode(await post(marketer, url))).toBe('FORBIDDEN');
    const first = (await post(owner, url).expect(200)).body as {
      supported: boolean;
      created: number;
    };
    expect(first.supported).toBe(true);
    expect(first.created).toBeGreaterThan(0);
    const rows = await pool.query<{ source: string; mock: boolean; platform: string }>(
      `select source, mock, platform, pii_ciphertext is not null as enc from leads where company_id = $1 and source = 'ads'`,
      [A.id],
    );
    expect(rows.rows.length).toBe(first.created);
    expect(rows.rows.every((x) => x.mock && x.platform === 'snapchat')).toBe(true);
    const again = (await post(owner, url).expect(200)).body as { created: number };
    expect(again.created).toBe(0);
    const view = (await connections(owner)).find((c) => c.id === conn.id);
    expect(view?.lastLeadSyncAt).not.toBeNull();
  });

  it('runs the scheduled sync and reschedules it', async () => {
    await pool.query(
      `update scheduled_jobs set run_at = now() - interval '1 second' where target_id = $1 and kind = 'ad_sync'`,
      [conn.id],
    );
    const before = (await connections(owner)).find((c) => c.id === conn.id)?.lastSyncAt ?? null;
    await app.get(JobsService).runDue();
    const after = (await connections(owner)).find((c) => c.id === conn.id);
    expect(after?.lastSyncAt).not.toBe(before);
    expect(after?.lastError).toBe('');
    const next = await pool.query<{ run_at: Date }>(
      `select run_at from scheduled_jobs where target_id = $1 and kind = 'ad_sync'`,
      [conn.id],
    );
    expect(next.rows[0]?.run_at.getTime()).toBeGreaterThan(Date.now() + 10 * 60_000);
  });

  it('developer apps: platform admins only, secrets never returned', async () => {
    expect(errorCode(await owner.agent.get('/api/v1/admin/ad-apps'))).toBe('FORBIDDEN');
    const body = {
      enabled: false,
      clientId: 'tt-app-id',
      clientSecret: 'tt-secret-value-123',
      apiVersion: 'v1.3',
    };
    expect(errorCode(await put(owner, '/api/v1/admin/ad-apps/tiktok', body))).toBe('FORBIDDEN');
    expect(
      errorCode(await put(admin, '/api/v1/admin/ad-apps/tiktok', { ...body, apiVersion: 'v24.0' })),
    ).toBe('VALIDATION_FAILED');
    expect(
      errorCode(
        await put(admin, '/api/v1/admin/ad-apps/tiktok', {
          ...body,
          developerToken: 'dev-token-1',
        }),
      ),
    ).toBe('VALIDATION_FAILED'); // Google only
    const saved = (await put(admin, '/api/v1/admin/ad-apps/tiktok', body).expect(200))
      .body as AdAppView;
    expect(saved).toMatchObject({ configured: true, enabled: false, hasClientSecret: true });
    const list = await admin.agent.get('/api/v1/admin/ad-apps').expect(200);
    expect(JSON.stringify(list.body)).not.toContain('tt-secret-value-123');
    const raw = await pool.query(`select * from ad_platform_apps where platform = 'tiktok'`);
    expect(JSON.stringify(raw.rows)).not.toContain('tt-secret-value-123');
    // Keeps the stored secret when omitted.
    const noSecret = {
      enabled: body.enabled,
      clientId: body.clientId,
      apiVersion: body.apiVersion,
    };
    const kept = (await put(admin, '/api/v1/admin/ad-apps/tiktok', noSecret).expect(200))
      .body as AdAppView;
    expect(kept.hasClientSecret).toBe(true);
    const audit = await pool.query(
      `select metadata from audit_events where action = 'admin.ad_app_update' and actor_user_id = $1`,
      [admin.id],
    );
    expect(audit.rows.length).toBe(2);
    expect(JSON.stringify(audit.rows)).not.toContain('tt-secret-value-123');
    // Disabled: new connections still use the mock.
    const platforms = (await owner.agent.get(`${base()}/platforms`).expect(200)).body as {
      data: { platform: string; mode: string }[];
    };
    expect(platforms.data.find((p) => p.platform === 'tiktok')?.mode).toBe('mock');
  });

  describe('live Meta adapter against a stubbed Graph API', () => {
    const seen: { method: string; url: URL; body: unknown }[] = [];
    let liveConn: AdConnectionView;

    beforeAll(() => {
      // Only this app instance sees an enabled Meta app: other test files share the database.
      vi.spyOn(app.get(AdAppsService), 'config').mockImplementation((p) =>
        Promise.resolve(
          p === 'meta'
            ? {
                clientId: 'meta-app',
                clientSecret: 'meta-secret',
                apiVersion: 'v24.0',
                updatedAt: 1,
              }
            : null,
        ),
      );
      const graph: FetchLike = (input, init) => {
        const url = new URL(input instanceof Request ? input.url : input.toString());
        const method = init?.method ?? 'GET';
        const raw = init?.body;
        seen.push({
          method,
          url,
          body: typeof raw === 'string' ? Object.fromEntries(new URLSearchParams(raw)) : raw,
        });
        const json = (b: unknown) => Promise.resolve(new Response(JSON.stringify(b)));
        const p = url.pathname.replace('/v24.0', '');
        if (url.host !== 'graph.facebook.com') throw new Error('unexpected host');
        if (p === '/oauth/access_token')
          return json(
            url.searchParams.get('grant_type') === 'fb_exchange_token'
              ? { access_token: 'LONG-LIVED-TOKEN', expires_in: 5_184_000 }
              : { access_token: 'SHORT-TOKEN' },
          );
        if (p === '/me/adaccounts')
          return json({
            data: [{ id: 'act_42', name: 'Real-shaped', currency: 'USD', account_status: 1 }],
          });
        if (p === '/act_42/campaigns' && method === 'GET')
          return json({
            data: [
              {
                id: '901',
                name: 'Leads',
                status: 'ACTIVE',
                objective: 'OUTCOME_LEADS',
                daily_budget: '2500',
              },
            ],
          });
        if (p === '/act_42/adsets')
          return json({ data: [{ id: '902', campaign_id: '901', status: 'ACTIVE' }] });
        if (p === '/act_42/ads')
          return json({ data: [{ id: '903', adset_id: '902', status: 'ACTIVE' }] });
        if (p === '/903/leads')
          return json({
            data: [
              {
                id: 'ML1',
                created_time: '2026-12-10T08:00:00+0000',
                campaign_id: '901',
                field_data: [
                  { name: 'full_name', values: ['Live Shape'] },
                  { name: 'email', values: ['lead@example.test'] },
                ],
              },
            ],
          });
        if (method === 'POST' && /^\/\d+$/.test(p)) return json({ success: true });
        return Promise.resolve(new Response('{"error":{"code":100}}', { status: 400 }));
      };
      app.get(AdPlatformRegistry).liveFetch = graph;
    });
    afterAll(() => {
      vi.restoreAllMocks();
      app.get(AdPlatformRegistry).liveFetch = undefined;
    });

    it('connects through OAuth and stores only encrypted tokens', async () => {
      const start = await post(owner, `${base()}/meta/connect`).expect(200);
      const authorize = new URL((start.body as { authorizeUrl: string }).authorizeUrl);
      expect(authorize.host).toBe('www.facebook.com');
      const state = authorize.searchParams.get('state') ?? '';
      await owner.agent
        .get(`/api/v1/integrations/oauth/callback?code=CODE-1&state=${encodeURIComponent(state)}`)
        .expect(302);
      const live = (await connections(owner)).find((c) => c.platform === 'meta');
      if (!live) throw new Error('live connection missing');
      liveConn = live;
      expect(live).toMatchObject({ mode: 'live', accountId: 'act_42', status: 'active' });
      const dump = JSON.stringify(
        (await pool.query(`select * from ad_connections where id = $1`, [live.id])).rows,
      );
      expect(dump).not.toContain('LONG-LIVED-TOKEN');
      expect(seen.some((s) => s.url.searchParams.get('code') === 'CODE-1')).toBe(true);
    });

    it('reads structure in account currency and imports live-shaped leads (not labelled mock)', async () => {
      const tree = await structure(owner, liveConn.id);
      expect(tree.find((e) => e.id === '901')).toMatchObject({
        dailyBudget: 25,
        objective: 'lead_generation',
      });
      const r = (await post(owner, `${base()}/connections/${liveConn.id}/leads/sync`).expect(200))
        .body as { created: number };
      expect(r.created).toBe(1);
      const lead = await pool.query<{ mock: boolean; external_id: string }>(
        `select mock, external_id from leads where company_id = $1 and provider = 'meta'`,
        [A.id],
      );
      expect(lead.rows).toEqual([{ mock: false, external_id: 'meta:ML1' }]);
    });

    it('pauses a live ad after approval; activation stays blocked without AMOS_LIVE_AD_WRITES', async () => {
      const url = `${base()}/connections/${liveConn.id}/actions`;
      const pause = await post(marketer, url, {
        action: 'set_status',
        level: 'ad',
        campaignId: '903',
        status: 'paused',
      }).expect(202);
      const ok = (
        await decide(owner, (pause.body as { approvalId: string }).approvalId).expect(201)
      ).body as { status: string; outcome: { output: { applied: boolean; mode: string } } };
      expect(ok.outcome.output).toMatchObject({ applied: true, mode: 'live' });
      const write = seen.find((s) => s.method === 'POST' && s.url.pathname.endsWith('/903'));
      expect(write?.body).toEqual({ status: 'PAUSED' });

      const activate = await post(marketer, url, {
        action: 'set_status',
        campaignId: '901',
        status: 'active',
      });
      expect(errorCode(activate)).toBe('LIVE_AD_WRITES_DISABLED');
      const adSet = await post(owner, `${base()}/connections/${liveConn.id}/ad-sets`, {
        campaignId: '901',
        name: 'x',
        dailyBudget: 10,
        optimizationGoal: 'leads',
        countries: ['SA'],
      });
      expect(errorCode(adSet)).toBe('LIVE_AD_WRITES_DISABLED');
      expect(
        seen.filter((s) => s.method === 'POST' && !s.url.pathname.includes('oauth')),
      ).toHaveLength(1);
    });
  });
});
