/**
 * Phase 17: media-buying analysis (objective-aware KPIs and health vs targets), fatigue signals,
 * audience analysis from ad-set insights, budget-neutral reallocation proposals that only become
 * approval requests on request, continuous-monitoring alerts, and tenant isolation.
 * Mock ad platforms and controlled synthetic rows only.
 */
import type { INestApplication } from '@nestjs/common';
import type pg from 'pg';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AdConnectionView, MediaBuyingAnalysis } from '@amos/shared';
import { MediaBuyingService } from '../src/optimization/media-buying.service.js';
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
const DAY = 86_400_000;
const iso = (d: Date) => d.toISOString().slice(0, 10);

describe('Phase 17: media buying', () => {
  let app: INestApplication;
  let server: App;
  let pool: pg.Pool;
  let owner: TestUser, analyst: TestUser, outsider: TestUser;
  let A: { id: string }, B: { id: string };
  let meta: AdConnectionView, tiktok: AdConnectionView;
  const base = (c = A) => `/api/v1/companies/${c.id}`;
  const post = (u: TestUser, p: string, body: object = {}) =>
    u.agent.post(p).set('x-csrf-token', u.csrf).send(body);
  const analysis = async (u: TestUser) =>
    (await u.agent.get(`${base()}/optimization/media-buying?days=14`).expect(200))
      .body as MediaBuyingAnalysis;

  async function connect(platform: string): Promise<AdConnectionView> {
    const start = await post(owner, `${base()}/integrations/${platform}/connect`).expect(200);
    const consent = await owner.agent
      .get(path((start.body as { authorizeUrl: string }).authorizeUrl))
      .expect(302);
    await owner.agent.get(path(consent.headers.location as string)).expect(302);
    const list = (
      (await owner.agent.get(`${base()}/integrations/connections`).expect(200)).body as {
        data: AdConnectionView[];
      }
    ).data;
    const found = list.find((c) => c.platform === platform);
    if (!found) throw new Error('no connection');
    return found;
  }

  /** Replaces one campaign's insights with controlled daily rows (14 days ending today). */
  async function seed(
    conn: AdConnectionView,
    campaignId: string,
    day: (i: number) => {
      spend: number;
      impressions: number;
      reach: number;
      clicks: number;
      leads: number;
    },
  ) {
    await pool.query('DELETE FROM ad_insights WHERE connection_id = $1 AND campaign_id = $2', [
      conn.id,
      campaignId,
    ]);
    for (let i = 0; i < 14; i++) {
      const d = day(i);
      await pool.query(
        `INSERT INTO ad_insights (company_id, connection_id, platform, mock, campaign_id, campaign_name,
           objective, day, currency, impressions, reach, clicks, leads, spend_micros)
         VALUES ($1,$2,$3,true,$4,$5,'lead_generation',$6,'USD',$7,$8,$9,$10,$11)`,
        [
          A.id,
          conn.id,
          conn.platform,
          campaignId,
          `${conn.platform} leads`,
          iso(new Date(Date.now() - (13 - i) * DAY)),
          d.impressions,
          d.reach,
          d.clicks,
          d.leads,
          d.spend * 1_000_000,
        ],
      );
    }
  }

  beforeAll(async () => {
    ({ app, server } = await createTestApp());
    pool = adminPool();
    owner = await registerUser(server, 'p17-owner');
    analyst = await registerUser(server, 'p17-analyst');
    outsider = await registerUser(server, 'p17-outsider');
    A = await createCompany(owner, 'P17 Co');
    B = await createCompany(outsider, 'P17 Other');
    await addMember(owner, A.id, analyst.email, 'analyst');
    meta = await connect('meta');
    tiktok = await connect('tiktok');
    const range = { from: iso(new Date(Date.now() - 13 * DAY)), to: iso(new Date()) };
    await post(owner, `${base()}/integrations/connections/${meta.id}/sync`, range).expect(200);
    await post(owner, `${base()}/integrations/connections/${tiktok.id}/sync`, range).expect(200);
    await owner.agent
      .put(`${base()}/resources/media_buying_targets/singleton`)
      .set('x-csrf-token', owner.csrf)
      .send({ data: { targetCpl: 6, minConversions: 10, minSpend: 50, maxShiftPct: 20 } })
      .expect(200);
  });
  afterAll(async () => {
    await pool.end();
    await app.close();
  });

  it('analyses synced campaigns per objective, with audiences from ad-set insights', async () => {
    const a = await analysis(analyst);
    expect(a.mock).toBe(true);
    expect(a.targets).toMatchObject({ targetCpl: 6, maxFrequency: 3 });
    expect(a.campaigns.length).toBe(10); // 5 synthetic campaigns x 2 connections
    const lead = a.campaigns.find(
      (c) => c.connectionId === meta.id && c.objective === 'lead_generation',
    );
    expect(lead?.health.kpi).toBe('cpl');
    expect(lead?.kpis.cpl).toBeGreaterThan(0);
    expect(lead?.dailyBudgetMicros).toBe(50_000_000);
    // Mock audience split: audience 2 gets 40% of spend but 25% of results.
    const aud2 = lead?.audiences.find((x) => x.adSetName.endsWith('audience 2'));
    expect(aud2).toMatchObject({ verdict: 'underperformer' });
    expect(aud2?.efficiencyIndex).toBeCloseTo(0.63, 1);
    const awareness = a.campaigns.find((c) => c.objective === 'awareness');
    expect(awareness?.health.kpi).toBe('cpm'); // never judged by CPL
    expect(a.audienceUnavailable).toEqual([]);
  });

  it('detects fatigue and proposes budget-neutral reallocation from controlled data', async () => {
    const metaLead = `meta-${meta.accountId}-003`;
    const tiktokLead = `tiktok-${tiktok.accountId}-003`;
    // Meta: efficient (CPL 5) but CTR halves in the second week while frequency climbs.
    await seed(meta, metaLead, (i) => ({
      spend: 100,
      impressions: 10_000,
      reach: i < 7 ? 5_000 : 2_500,
      clicks: i < 7 ? 200 : 100,
      leads: 20,
    }));
    // TikTok: stable CTR, inefficient (CPL 20).
    await seed(tiktok, tiktokLead, () => ({
      spend: 100,
      impressions: 10_000,
      reach: 6_000,
      clicks: 150,
      leads: 5,
    }));
    const a = await analysis(owner);
    const m = a.campaigns.find((c) => c.campaignId === metaLead);
    const t = a.campaigns.find((c) => c.campaignId === tiktokLead);
    expect(m?.fatigue).toMatchObject({ ctrDropPct: 50, frequencyHigh: true });
    expect(m?.health).toMatchObject({ status: 'good', value: 5, target: 6 });
    expect(t?.fatigue).toBeNull();
    expect(t?.health.status).toBe('poor');
    const proposals = a.allocation.filter((p) => [metaLead, tiktokLead].includes(p.campaignId));
    expect(proposals).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          campaignId: tiktokLead,
          direction: 'decrease',
          currentDailyBudgetMicros: 50_000_000,
          proposedDailyBudgetMicros: 40_000_000,
        }),
        expect.objectContaining({
          campaignId: metaLead,
          direction: 'increase',
          proposedDailyBudgetMicros: 60_000_000,
        }),
      ]),
    );

    // Acting on a proposal is a normal, approval-gated budget request (nothing applied yet).
    const inc = proposals.find((p) => p.direction === 'increase');
    const res = await post(owner, `${base()}/integrations/connections/${meta.id}/actions`, {
      action: 'set_daily_budget',
      campaignId: metaLead,
      dailyBudget: (inc?.proposedDailyBudgetMicros ?? 0) / 1_000_000,
    });
    expect(res.status).toBe(202);
    expect(res.body).toMatchObject({ status: 'approval_required' });
    const live = await analysis(owner);
    // Nothing changed on the (mock) platform until a human approves.
    expect(live.campaigns.find((c) => c.campaignId === metaLead)?.dailyBudgetMicros).toBe(
      50_000_000,
    );
  });

  it('raises monitoring alerts without changing anything', async () => {
    const before = await pool.query<{ n: string }>(
      "SELECT count(*) AS n FROM approvals WHERE company_id = $1 AND status = 'approved'",
      [A.id],
    );
    const out = await app.get(MediaBuyingService).monitor({ companyId: A.id, userId: '' });
    expect(out.alerts).toBeGreaterThanOrEqual(2);
    const n = await pool.query(
      "SELECT params FROM notifications WHERE company_id = $1 AND kind = 'performance_alert'",
      [A.id],
    );
    expect(n.rowCount).toBeGreaterThanOrEqual(1);
    const after = await pool.query<{ n: string }>(
      "SELECT count(*) AS n FROM approvals WHERE company_id = $1 AND status = 'approved'",
      [A.id],
    );
    expect(after.rows[0]?.n).toBe(before.rows[0]?.n);
  });

  it('keeps targets and analysis inside the company and validates targets', async () => {
    expect(errorCode(await outsider.agent.get(`${base()}/optimization/media-buying`))).toBe(
      'TENANT_ACCESS_DENIED',
    );
    const empty = (await outsider.agent.get(`${base(B)}/optimization/media-buying`).expect(200))
      .body as MediaBuyingAnalysis;
    expect(empty.campaigns).toEqual([]);
    expect(
      errorCode(
        await analyst.agent
          .put(`${base()}/resources/media_buying_targets/singleton`)
          .set('x-csrf-token', analyst.csrf)
          .send({ data: { targetCpl: 5 } }),
      ),
    ).toBe('FORBIDDEN');
    expect(
      errorCode(
        await owner.agent
          .put(`${base()}/resources/media_buying_targets/singleton`)
          .set('x-csrf-token', owner.csrf)
          .send({ data: { maxShiftPct: 90 } }),
      ),
    ).toBe('VALIDATION_FAILED');
    expect(errorCode(await analyst.agent.get(`${base()}/optimization/media-buying?days=400`))).toBe(
      'VALIDATION_FAILED',
    );
  });
});
