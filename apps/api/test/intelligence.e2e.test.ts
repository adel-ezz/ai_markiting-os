/**
 * Phase 21 (ADR-0034): expertise base with revisions, explainable recommendation reports that
 * judge campaigns by CRM outcomes rather than CPL alone, the decision journal with automatic
 * outcome judging, learning from outcomes, permissions and tenant isolation.
 * Mock ad connection with controlled synthetic insights; nothing is sent to a platform.
 */
import type { INestApplication } from '@nestjs/common';
import type pg from 'pg';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  AdConnectionView,
  DecisionView,
  ExpertiseRevisionView,
  ExpertiseView,
  IntelReportSummary,
  IntelReportView,
} from '@amos/shared';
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
const DAY = 86_400_000;
const iso = (d: Date) => d.toISOString().slice(0, 10);

describe('Phase 21: media buying intelligence', () => {
  let app: INestApplication;
  let server: App;
  let pool: pg.Pool;
  let owner: TestUser, marketer: TestUser, analyst: TestUser, outsider: TestUser;
  let A: { id: string }, B: { id: string };
  let meta: AdConnectionView;
  let report: IntelReportView;
  const base = (c = A) => `/api/v1/companies/${c.id}/intelligence`;
  const post = (u: TestUser, p: string, body: object = {}) =>
    u.agent.post(p).set('x-csrf-token', u.csrf).send(body);
  const put = (u: TestUser, p: string, body: object = {}) =>
    u.agent.put(p).set('x-csrf-token', u.csrf).send(body);
  const run = async (u: TestUser) =>
    (
      (await post(u, `${base()}/reports`, { days: 14 }).expect(201)).body as {
        data: IntelReportView;
      }
    ).data;

  async function insights(campaignId: string, spendPerDay: number, leadsPerDay: number) {
    for (let i = 0; i < 14; i++)
      await pool.query(
        `INSERT INTO ad_insights (company_id, connection_id, platform, mock, campaign_id, campaign_name,
           objective, day, currency, impressions, reach, clicks, leads, spend_micros)
         VALUES ($1,$2,'meta',true,$3,$4,'lead_generation',$5,'USD',10000,6000,200,$6,$7)`,
        [
          A.id,
          meta.id,
          campaignId,
          `Campaign ${campaignId}`,
          iso(new Date(Date.now() - (13 - i) * DAY)),
          leadsPerDay,
          spendPerDay * 1_000_000,
        ],
      );
  }

  beforeAll(async () => {
    ({ app, server } = await createTestApp());
    pool = adminPool();
    owner = await registerUser(server, 'p21-owner');
    marketer = await registerUser(server, 'p21-marketer');
    analyst = await registerUser(server, 'p21-analyst');
    outsider = await registerUser(server, 'p21-outsider');
    A = await createCompany(owner, 'P21 Clinic');
    B = await createCompany(outsider, 'P21 Other');
    await addMember(owner, A.id, marketer.email, 'marketer');
    await addMember(owner, A.id, analyst.email, 'analyst');
    const start = await post(owner, `/api/v1/companies/${A.id}/integrations/meta/connect`).expect(
      200,
    );
    const consent = await owner.agent
      .get(path((start.body as { authorizeUrl: string }).authorizeUrl))
      .expect(302);
    await owner.agent.get(path(consent.headers.location as string)).expect(302);
    meta = (
      (await owner.agent.get(`/api/v1/companies/${A.id}/integrations/connections`).expect(200))
        .body as {
        data: AdConnectionView[];
      }
    ).data[0] as AdConnectionView;
    // "cheap": $5 leads that rarely buy; "good": $20 leads that often buy.
    await insights('cheap', 100, 20);
    await insights('good', 100, 5);
    const rows = ['external_id,email,status,platform,campaign_id,value,lead_date'];
    const today = iso(new Date());
    for (let i = 0; i < 200; i++)
      rows.push(
        `c${String(i)},c${String(i)}@example.com,${i < 2 ? 'won' : i < 10 ? 'qualified' : 'new'},meta,cheap,${i < 2 ? 1000 : ''},${today}`,
      );
    for (let i = 0; i < 50; i++)
      rows.push(
        `g${String(i)},g${String(i)}@example.com,${i < 10 ? 'won' : i < 30 ? 'qualified' : 'new'},meta,good,${i < 10 ? 1000 : ''},${today}`,
      );
    await post(owner, `/api/v1/companies/${A.id}/crm/leads/import`, {
      csv: rows.join('\n'),
    }).expect(200);
    await owner.agent
      .put(`/api/v1/companies/${A.id}/resources/company_profile/singleton`)
      .set('x-csrf-token', owner.csrf)
      .send({ data: { industry: 'Dental clinic' } })
      .expect(200);
  });
  afterAll(async () => {
    await pool.end();
    await app.close();
  });

  it('seeds editable starter expertise and keeps an immutable revision history', async () => {
    const list = (await analyst.agent.get(`${base()}/expertise`).expect(200)).body as {
      data: ExpertiseView[];
    };
    expect(list.data.length).toBe(4);
    expect(list.data.every((e) => e.source === 'starter')).toBe(true);
    const entry = {
      kind: 'benchmark',
      title: 'Clinic ROAS',
      body: 'Dental clinics in our market return at least 4x on ad spend when leads are followed up.',
      tags: { industries: ['clinic'] },
      benchmark: { kpi: 'roas', good: 4, poor: 1 },
    };
    await post(analyst, `${base()}/expertise`, entry).expect(403);
    await post(outsider, `${base()}/expertise`, entry).expect(403);
    expect(
      (await post(owner, `${base()}/expertise`, { ...entry, benchmark: undefined }).expect(400))
        .status,
    ).toBe(400);
    const created = (
      (await post(marketer, `${base()}/expertise`, entry).expect(201)).body as {
        data: ExpertiseView;
      }
    ).data;
    expect(created).toMatchObject({ version: 1, source: 'manual', track: { success: 0 } });
    const updated = (
      (
        await put(owner, `${base()}/expertise/${created.id}`, {
          version: 1,
          entry: { ...entry, title: 'Clinic ROAS target' },
        }).expect(200)
      ).body as { data: ExpertiseView }
    ).data;
    expect(updated.version).toBe(2);
    expect(
      errorCode(
        await put(owner, `${base()}/expertise/${created.id}`, { version: 1, entry }).expect(409),
      ),
    ).toBe('CONFLICT');
    const revs = (
      (await analyst.agent.get(`${base()}/expertise/${created.id}/revisions`).expect(200)).body as {
        data: ExpertiseRevisionView[];
      }
    ).data;
    expect(revs.map((r) => [r.version, r.entry.title])).toEqual([
      [2, 'Clinic ROAS target'],
      [1, 'Clinic ROAS'],
    ]);
    await expect(
      pool.query(`UPDATE expertise_revisions SET version = 9 WHERE entry_id = $1`, [created.id]),
    ).rejects.toThrow(/append-only/);
    // Starter entries can be deleted; the deletion itself is a revision.
    const starter = list.data[2] as ExpertiseView;
    await owner.agent
      .delete(`${base()}/expertise/${starter.id}`)
      .set('x-csrf-token', owner.csrf)
      .expect(204);
    const after = (
      (await owner.agent.get(`${base()}/expertise/${starter.id}/revisions`).expect(200)).body as {
        data: ExpertiseRevisionView[];
      }
    ).data;
    expect(after[0]?.entry).toMatchObject({ deleted: true });
    const imported = await post(owner, `${base()}/expertise/import`, {
      entries: [
        {
          kind: 'warning',
          title: 'Snap leads need fast follow-up',
          body: 'Call Snapchat leads within an hour.',
          tags: { platforms: ['snapchat'] },
        },
      ],
    }).expect(200);
    expect(imported.body).toEqual({ data: { imported: 1 } });

    // Phase 16 advisor notes join the base on request, once.
    await post(owner, `/api/v1/companies/${A.id}/resources/expertise_note`, {
      name: 'Rotate hooks before cutting budget',
      data: { situation: 'CTR falls while frequency climbs.', action: 'Rotate two new hooks.' },
    }).expect(201);
    await post(analyst, `${base()}/expertise/import-notes`).expect(403);
    expect((await post(owner, `${base()}/expertise/import-notes`).expect(200)).body).toEqual({
      data: { imported: 1, skipped: 0 },
    });
    expect((await post(owner, `${base()}/expertise/import-notes`).expect(200)).body).toEqual({
      data: { imported: 0, skipped: 1 },
    });
    const all = (
      (await owner.agent.get(`${base()}/expertise`).expect(200)).body as { data: ExpertiseView[] }
    ).data;
    expect(all.find((e) => e.title === 'Rotate hooks before cutting budget')).toMatchObject({
      kind: 'rule_of_thumb',
      source: 'import',
      body: 'Situation: CTR falls while frequency climbs.\nAction: Rotate two new hooks.',
    });
  });

  it('runs an explainable report that judges by CRM revenue, not cost per lead', async () => {
    report = await run(analyst);
    expect(report.mock).toBe(true);
    const shift = report.recommendations.find((r) => r.action === 'shift_budget');
    expect(shift).toMatchObject({
      subject: { campaignId: 'cheap' },
      counterpart: { campaignId: 'good' },
      metric: 'roas',
      mock: true,
    });
    const cpl = shift?.factors.filter((f) => f.id === 'cpl').map((f) => [f.subject, f.value]);
    expect(cpl).toEqual([
      ['self', 7],
      ['counterpart', 28],
    ]);
    // The clinic ROAS benchmark (industry tag) is applied and cited.
    expect(shift?.factors.find((f) => f.id === 'roas' && f.subject === 'self')).toMatchObject({
      value: 1.43,
      benchmark: 4,
      source: 'crm',
    });
    expect(shift?.expertise.map((e) => e.title)).toContain(
      'Judge lead campaigns by qualified leads and sales, not cost per lead',
    );
    expect(
      report.recommendations.find((r) => r.action === 'fix_lead_quality')?.subject?.campaignId,
    ).toBe('cheap');
    const econ = report.economics.find((e) => e.campaignId === 'good')?.e;
    expect(econ).toMatchObject({ leads: 50, won: 10, revenue: 10000, roas: 7.14, poas: null });

    // With a gross margin the comparison moves to profit on ad spend.
    await put(analyst, `${base()}/settings`, { grossMarginPct: 40 }).expect(403);
    await put(owner, `${base()}/settings`, { grossMarginPct: 40 }).expect(200);
    const withMargin = await run(owner);
    expect(withMargin.recommendations.find((r) => r.action === 'shift_budget')?.metric).toBe(
      'poas',
    );

    const list = (
      (await analyst.agent.get(`${base()}/reports`).expect(200)).body as {
        data: IntelReportSummary[];
      }
    ).data;
    expect(list.map((r) => r.id)).toEqual([withMargin.id, report.id]);
    const again = (
      (await analyst.agent.get(`${base()}/reports/${report.id}`).expect(200)).body as {
        data: IntelReportView;
      }
    ).data;
    expect(again).toEqual(report);
    await expect(
      pool.query(`UPDATE intelligence_reports SET mock = false WHERE id = $1`, [report.id]),
    ).rejects.toThrow(/append-only/);
    const { rows } = await pool.query(
      `SELECT 1 FROM audit_events WHERE company_id = $1 AND action = 'intel.report_run'`,
      [A.id],
    );
    expect(rows.length).toBe(2);
  });

  it('records decisions with a measured baseline and judges them automatically', async () => {
    const shift = report.recommendations.find((r) => r.action === 'shift_budget');
    const body = {
      category: 'budget',
      action: 'shift_budget',
      title: 'Move 20% from cheap to good',
      rationale: 'Cheap leads do not buy; follow the CRM revenue.',
      platform: 'meta',
      campaignId: 'cheap',
      kpi: 'cpl',
      expected: 'down',
      reviewAfterDays: 7,
      reportId: report.id,
      recommendationKey: shift?.key,
      expertiseIds: shift?.expertise.map((e) => e.id) ?? [],
    };
    await post(analyst, `${base()}/decisions`, body).expect(403);
    expect(
      errorCode(
        await post(owner, `${base()}/decisions`, {
          ...body,
          expertiseIds: ['00000000-0000-4000-8000-000000000000'],
        }).expect(400),
      ),
    ).toBe('VALIDATION_FAILED');
    const d = (
      (await post(marketer, `${base()}/decisions`, body).expect(201)).body as { data: DecisionView }
    ).data;
    expect(d).toMatchObject({ outcome: 'pending', baseline: 5, mock: true });
    // Simulate the review window: the decision was taken 7 days ago when CPL was 10.
    await pool.query(
      `UPDATE decisions SET decided_at = now() - interval '7 days', review_at = now() - interval '1 minute', baseline = 10 WHERE id = $1`,
      [d.id],
    );
    await pool.query(
      `UPDATE scheduled_jobs SET run_at = now() - interval '1 minute' WHERE target_id = $1`,
      [d.id],
    );
    while ((await app.get(JobsService).runDue()) > 0);
    const judged = (
      (await analyst.agent.get(`${base()}/decisions`).expect(200)).body as { data: DecisionView[] }
    ).data[0];
    expect(judged).toMatchObject({
      outcome: 'success',
      judgedBy: 'auto',
      after: 5,
      changePct: -50,
    });

    // Learning: the next report cites this category's track record, and the expertise its record.
    const next = await run(owner);
    const rec = next.recommendations.find((r) => r.action === 'shift_budget');
    expect(rec?.history).toMatchObject({ success: 1, failure: 0, successRate: 0.67 });
    expect(rec?.factors.find((f) => f.id === 'history_success_rate')?.effect).toBe('supports');
    const entries = (
      (await owner.agent.get(`${base()}/expertise`).expect(200)).body as { data: ExpertiseView[] }
    ).data;
    const cited = entries.find((e) => e.id === body.expertiseIds[0]);
    expect(cited?.track.success).toBe(1);

    // A person can override a verdict, with a note; it is audited.
    const manual = await put(owner, `${base()}/decisions/${d.id}/outcome`, {
      outcome: 'inconclusive',
      note: 'A promotion ran at the same time.',
    }).expect(200);
    expect((manual.body as { data: DecisionView }).data).toMatchObject({
      outcome: 'inconclusive',
      judgedBy: 'manual',
    });
  });

  it('keeps every intelligence record inside its company', async () => {
    await outsider.agent.get(`${base()}/reports/${report.id}`).expect(403);
    await outsider.agent.get(`${base(B)}/reports/${report.id}`).expect(404);
    expect(
      ((await outsider.agent.get(`${base(B)}/decisions`).expect(200)).body as { data: unknown[] })
        .data,
    ).toEqual([]);
    const theirs = (
      (await outsider.agent.get(`${base(B)}/expertise`).expect(200)).body as {
        data: ExpertiseView[];
      }
    ).data;
    expect(theirs.every((e) => e.source === 'starter')).toBe(true);
    const { rows } = await pool.query(
      `SELECT count(*)::int n FROM decisions WHERE company_id = $1`,
      [B.id],
    );
    expect(rows[0]).toEqual({ n: 0 });
  });
});
