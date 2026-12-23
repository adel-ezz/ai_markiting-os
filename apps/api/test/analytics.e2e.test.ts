import type { INestApplication } from '@nestjs/common';
import type pg from 'pg';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  computeKpis,
  type AdConnectionView,
  type AnalyticsOverview,
  type ReportScheduleView,
  type ReportSummaryView,
  type ReportView,
} from '@amos/shared';
import { ProviderRegistry } from '../src/ai/providers/provider-registry.js';
import type { MockLlmProvider } from '../src/ai/providers/mock-llm.provider.js';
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
const RANGE = 'from=2026-11-08&to=2026-11-14';

describe('Phase 09: analytics, reports and exports', () => {
  let app: INestApplication;
  let server: App;
  let pool: pg.Pool;
  let llm: MockLlmProvider;
  let jobs: JobsService;
  let owner: TestUser, analyst: TestUser, creative: TestUser, outsider: TestUser;
  let A: { id: string }, B: { id: string };
  let connectionId: string;
  const base = (c = A) => `/api/v1/companies/${c.id}`;
  const post = (u: TestUser, p: string, body: object = {}) =>
    u.agent.post(p).set('x-csrf-token', u.csrf).send(body);
  const overview = async (u: TestUser, q = RANGE) =>
    (await u.agent.get(`${base()}/analytics/overview?${q}`).expect(200)).body as AnalyticsOverview;

  beforeAll(async () => {
    ({ app, server } = await createTestApp());
    pool = adminPool();
    llm = app.get(ProviderRegistry).resolve('mock', 'mock-small').provider as MockLlmProvider;
    jobs = app.get(JobsService);
    owner = await registerUser(server, 'an-owner');
    analyst = await registerUser(server, 'an-analyst');
    creative = await registerUser(server, 'an-creative');
    outsider = await registerUser(server, 'an-outsider');
    A = await createCompany(owner, 'Metrics Co');
    B = await createCompany(outsider, 'Other Metrics Co');
    await addMember(owner, A.id, analyst.email, 'analyst');
    await addMember(owner, A.id, creative.email, 'creative');
    const start = await post(owner, `${base()}/integrations/meta/connect`).expect(200);
    const consent = await owner.agent
      .get(path((start.body as { authorizeUrl: string }).authorizeUrl))
      .expect(302);
    await owner.agent.get(path(consent.headers.location as string)).expect(302);
    const conns = (
      (await owner.agent.get(`${base()}/integrations/connections`).expect(200)).body as {
        data: AdConnectionView[];
      }
    ).data;
    connectionId = conns[0]?.id ?? '';
    // Current and previous period, so comparisons exist.
    await post(owner, `${base()}/integrations/connections/${connectionId}/sync`, {
      from: '2026-11-01',
      to: '2026-11-14',
    }).expect(200);
  });
  afterAll(async () => {
    await pool.end();
    await app.close();
  });

  it('validates queries and isolates tenants', async () => {
    expect(
      errorCode(
        await owner.agent.get(`${base()}/analytics/overview?from=2025-01-01&to=2026-11-14`),
      ),
    ).toBe('VALIDATION_FAILED');
    expect(errorCode(await owner.agent.get(`${base()}/analytics/overview?from=x&to=y`))).toBe(
      'VALIDATION_FAILED',
    );
    expect(errorCode(await outsider.agent.get(`${base()}/analytics/overview?${RANGE}`))).toBe(
      'TENANT_ACCESS_DENIED',
    );
    const empty = (await outsider.agent.get(`${base(B)}/analytics/overview?${RANGE}`).expect(200))
      .body as AnalyticsOverview;
    expect(empty.campaigns).toEqual([]);
    expect(empty.byObjective).toEqual([]);
  });

  it('aggregates in the database consistently with raw rows and the KPI engine', async () => {
    const o = await overview(analyst);
    expect(o.mock).toBe(true);
    expect(o.currencies).toEqual(['USD']);
    expect(o.previousRange).toEqual({ from: '2026-11-01', to: '2026-11-07' });
    expect(o.daily).toHaveLength(7);
    const raw = await pool.query<{ spend: string; clicks: string; n: string }>(
      `select sum(spend_micros) spend, sum(clicks) clicks, count(*) n from ad_insights
        where company_id = $1 and day between '2026-11-08' and '2026-11-14'`,
      [A.id],
    );
    expect(o.totals.spendMicros).toBe(Number(raw.rows[0]?.spend));
    expect(o.totals.clicks).toBe(Number(raw.rows[0]?.clicks));
    expect(o.daily.reduce((s, d) => s + d.spendMicros, 0)).toBe(o.totals.spendMicros);
    for (const c of o.campaigns) {
      const k = computeKpis(c.totals, c.objective);
      const first = c.scorecard.primary[0];
      if (first) expect(first.value).toBe(k[first.id]);
    }
  });

  it('judges each objective by its own KPIs', async () => {
    const o = await overview(analyst);
    const by = new Map(o.byObjective.map((s) => [s.objective, s]));
    const awareness = by.get('awareness');
    expect(awareness?.primary.map((i) => i.id)).toEqual(['reach', 'cpm', 'frequency']);
    expect(awareness?.notUsed).toContain('cpl');
    const leads = by.get('lead_generation');
    expect(leads?.primary.map((i) => i.id)).toEqual(['leads', 'cpl', 'lead_quality_rate']);
    expect(leads?.primary.find((i) => i.id === 'lead_quality_rate')?.value).toBeNull(); // needs CRM
    expect(leads?.primary.find((i) => i.id === 'cpl')?.change).not.toBeNull();
    const sales = by.get('sales');
    expect(sales?.primary.map((i) => i.id)).toEqual(['roas', 'cpa', 'revenue']);
    const filtered = await overview(analyst, `${RANGE}&objective=sales`);
    expect(filtered.campaigns.every((c) => c.objective === 'sales')).toBe(true);
    expect(filtered.byObjective.map((s) => s.objective)).toEqual(['sales']);
  });

  it('exports CSV safely (formula injection neutralised)', async () => {
    await pool.query(
      `insert into ad_insights (company_id, connection_id, platform, mock, campaign_id, campaign_name,
         objective, day, currency, impressions, clicks, spend_micros)
       values ($1, $2, 'meta', true, 'evil-1', '=HYPERLINK("https://evil.example","x")',
         'traffic', '2026-11-10', 'USD', 100, 5, 1000000)`,
      [A.id, connectionId],
    );
    const res = await analyst.agent.get(`${base()}/analytics/export.csv?${RANGE}`).expect(200);
    expect(res.headers['content-type']).toContain('text/csv');
    expect(res.headers['content-disposition']).toContain('attachment');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    const text = res.text;
    expect(text.charCodeAt(0)).toBe(0xfeff);
    expect(text).toContain('platform,campaign_id,campaign_name');
    expect(text).toContain(`"'=HYPERLINK(""https://evil.example"",""x"")"`);
    expect(text).not.toMatch(/,=HYPERLINK/);
  });

  it('generates reports with labelled AI summaries; permissions enforced', async () => {
    expect(
      errorCode(
        await post(creative, `${base()}/reports`, {
          title: 'Weekly',
          from: '2026-11-08',
          to: '2026-11-14',
        }),
      ),
    ).toBe('FORBIDDEN');
    llm.reset();
    llm.enqueue({ content: '- Leads grew while CPL fell.\n- Data is synthetic.' });
    const r = (
      await post(analyst, `${base()}/reports`, {
        title: 'Week 46',
        from: '2026-11-08',
        to: '2026-11-14',
        aiSummary: true,
      }).expect(201)
    ).body as ReportView;
    expect(r).toMatchObject({ mock: true, summaryMock: true, scheduled: false });
    expect(r.summary).toContain('synthetic');
    // The model received numbers only, framed as data, with the objective rule.
    const sent = JSON.stringify(llm.requests.at(-1));
    expect(sent).toContain('do not judge by');
    expect(sent).toContain('lead_generation');
    const got = (await creative.agent.get(`${base()}/reports/${r.id}`).expect(200))
      .body as ReportView;
    expect(got.snapshot.byObjective.length).toBe(r.snapshot.byObjective.length);
    const list = (await creative.agent.get(`${base()}/reports`).expect(200)).body as {
      data: ReportSummaryView[];
    };
    expect(list.data.map((x) => x.id)).toContain(r.id);
    expect(errorCode(await outsider.agent.get(`${base(B)}/reports/${r.id}`))).toBe('NOT_FOUND');
    await analyst.agent
      .delete(`${base()}/reports/${r.id}`)
      .set('x-csrf-token', analyst.csrf)
      .expect(204);
  });

  it('runs scheduled reports and stops when the owner loses permission', async () => {
    const s = (
      await post(analyst, `${base()}/report-schedules`, {
        title: 'Weekly digest',
        frequency: 'weekly',
      }).expect(201)
    ).body as ReportScheduleView;
    expect(new Date(s.nextRunAt).getUTCDay()).toBe(1); // Monday
    const due = () =>
      pool.query(
        `update scheduled_jobs set run_at = now() - interval '1 second' where target_id = $1`,
        [s.id],
      );
    await due();
    expect(await jobs.runDue()).toBeGreaterThanOrEqual(1);
    const reports = (await analyst.agent.get(`${base()}/reports`).expect(200)).body as {
      data: ReportSummaryView[];
    };
    expect(reports.data.some((r) => r.scheduled && r.title.startsWith('Weekly digest'))).toBe(true);
    const after = (
      (await analyst.agent.get(`${base()}/report-schedules`).expect(200)).body as {
        data: ReportScheduleView[];
      }
    ).data.find((x) => x.id === s.id);
    expect(after?.lastRunAt).not.toBeNull();
    const next = await pool.query(`select run_at from scheduled_jobs where target_id = $1`, [s.id]);
    expect(next.rowCount).toBe(1);

    // Owner of the schedule demoted: the next run deactivates instead of generating.
    await owner.agent
      .patch(`${base()}/members/${analyst.id}`)
      .set('x-csrf-token', owner.csrf)
      .send({ role: 'viewer' })
      .expect(200);
    await due();
    await jobs.runDue();
    const off = (
      (await owner.agent.get(`${base()}/report-schedules`).expect(200)).body as {
        data: ReportScheduleView[];
      }
    ).data.find((x) => x.id === s.id);
    expect(off?.active).toBe(false);
    expect(off?.lastError).toContain('reports:manage');
  });
});
