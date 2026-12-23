/**
 * Phase 23 (ADR-0036): founder knowledge files (CSV / Excel / PDF → disabled expertise drafts),
 * historical replay of uploaded past performance through the intelligence engine, versioned
 * founder feedback on recommendations and accuracy over time. Synthetic, labelled data only.
 */
import type { INestApplication } from '@nestjs/common';
import type pg from 'pg';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  AccuracyMonth,
  ExpertiseView,
  IntelReportSummary,
  IntelReportView,
  KnowledgeImportResult,
  RecommendationFeedbackView,
} from '@amos/shared';
import { makePdf } from './fixtures/pdf.js';
import { makeXlsx } from './fixtures/xlsx.js';
import {
  addMember,
  adminPool,
  createCompany,
  createTestApp,
  errorCode,
  registerUser,
  type TestUser,
} from './helpers.js';

// Synthetic history (labelled): "Cheap Leads" wins on CPL but never sells; "Qualified Funnel"
// costs more per lead and produces almost all revenue.
const HISTORY = [
  'platform,campaign,objective,from,to,currency,spend,impressions,clicks,leads,qualified,booked,attended,won,won_value',
  'meta,Cheap Leads,lead_generation,2026-09-01,2026-09-30,USD,3000,300000,6000,300,15,10,6,1,400',
  'meta,Cheap Leads,lead_generation,2026-10-01,2026-10-31,USD,3000,310000,6100,310,14,9,5,1,450',
  'meta,Qualified Funnel,lead_generation,2026-09-01,2026-09-30,USD,3000,120000,2400,60,40,30,24,12,18000',
  'meta,Qualified Funnel,lead_generation,2026-10-01,2026-10-31,USD,3000,125000,2500,62,42,31,25,13,19500',
  'meta,Broken Row,lead_generation,2026-10-01,not-a-date,USD,10,1,1,1,0,0,0,0,0',
].join('\n');

describe('Phase 23: founder knowledge, historical replay and feedback', () => {
  let app: INestApplication;
  let server: App;
  let pool: pg.Pool;
  let owner: TestUser, marketer: TestUser, analyst: TestUser, outsider: TestUser;
  let A: { id: string }, B: { id: string };
  let replay: IntelReportView;
  const base = (c = A) => `/api/v1/companies/${c.id}/intelligence`;
  const post = (u: TestUser, p: string, body: object = {}) =>
    u.agent.post(p).set('x-csrf-token', u.csrf).send(body);

  beforeAll(async () => {
    ({ app, server } = await createTestApp());
    pool = adminPool();
    owner = await registerUser(server, 'p23-owner');
    marketer = await registerUser(server, 'p23-marketer');
    analyst = await registerUser(server, 'p23-analyst');
    outsider = await registerUser(server, 'p23-outsider');
    A = await createCompany(owner, 'P23 Clinic');
    B = await createCompany(outsider, 'P23 Other');
    await addMember(owner, A.id, marketer.email, 'marketer');
    await addMember(owner, A.id, analyst.email, 'analyst');
  });
  afterAll(async () => {
    await pool.end();
    await app.close();
  });

  it('imports expertise from CSV, Excel and PDF as disabled drafts, reporting bad rows', async () => {
    const csv = [
      'kind,title,body,platforms,objectives,industries,categories,benchmark_kpi,benchmark_good,benchmark_poor',
      'principle,Judge clinics by booked visits,"Cheap leads that never book are waste; compare cost per attended visit, not CPL.",meta;tiktok,lead_generation,Healthcare,budget;lead_quality,,,',
      'benchmark,Clinic CPL range,Typical CPL for aesthetic clinics in the region.,meta,lead_generation,Healthcare,budget,cpl,8,25',
      'unknown_kind,Bad,This row has an unknown kind.,,,,,,,',
    ].join('\n');
    await post(analyst, `${base()}/expertise/import-file`, {
      format: 'csv',
      content: csv,
      fileName: 'notes.csv',
    }).expect(403);
    const res = (
      (
        await post(marketer, `${base()}/expertise/import-file`, {
          format: 'csv',
          content: csv,
          fileName: 'notes.csv',
        }).expect(200)
      ).body as { data: KnowledgeImportResult }
    ).data;
    expect(res.drafts).toBe(2);
    expect(res.errors).toHaveLength(1);
    expect(res.errors[0]?.row).toBe(3);

    const xlsx = makeXlsx([
      ['title', 'body', 'kind'],
      [
        'Refresh creatives every 3 weeks',
        'Frequency above 3 with falling CTR means fatigue.',
        'rule_of_thumb',
      ],
    ]).toString('base64');
    expect(
      (
        (
          await post(marketer, `${base()}/expertise/import-file`, {
            format: 'xlsx',
            content: xlsx,
            fileName: 'rules.xlsx',
          }).expect(200)
        ).body as { data: KnowledgeImportResult }
      ).data.drafts,
    ).toBe(1);

    const pdf = makePdf([
      'Media buying playbook for clinics.',
      'Move budget toward campaigns with the lowest cost per attended visit.',
    ]).toString('base64');
    expect(
      (
        (
          await post(marketer, `${base()}/expertise/import-file`, {
            format: 'pdf',
            content: pdf,
            fileName: 'Playbook.pdf',
          }).expect(200)
        ).body as { data: KnowledgeImportResult }
      ).data.drafts,
    ).toBe(1);
    expect(
      errorCode(
        await post(marketer, `${base()}/expertise/import-file`, {
          format: 'pdf',
          content: Buffer.from('not a pdf at all').toString('base64'),
          fileName: 'x.pdf',
        }).expect(400),
      ),
    ).toBe('VALIDATION_FAILED');
    expect(
      errorCode(
        await post(marketer, `${base()}/expertise/import-file`, {
          format: 'xlsx',
          content: '***',
          fileName: 'x.xlsx',
        }).expect(400),
      ),
    ).toBe('VALIDATION_FAILED');

    const all = (
      (await analyst.agent.get(`${base()}/expertise`).expect(200)).body as {
        data: ExpertiseView[];
      }
    ).data;
    const imported = all.filter((e) => e.source === 'import');
    expect(imported.map((e) => e.title).sort()).toEqual([
      'Clinic CPL range',
      'Judge clinics by booked visits',
      'Playbook',
      'Refresh creatives every 3 weeks',
    ]);
    expect(imported.every((e) => !e.enabled)).toBe(true);
    expect(imported.find((e) => e.title === 'Playbook')?.body).toContain('cost per attended visit');
    expect(imported.find((e) => e.title === 'Clinic CPL range')?.benchmark).toEqual({
      kpi: 'cpl',
      good: 8,
      poor: 25,
    });
    await post(outsider, `${base()}/expertise/import-file`, {
      format: 'csv',
      content: csv,
      fileName: 'x.csv',
    }).expect(403);
  });

  it('replays uploaded history: profitability beats cheap leads', async () => {
    await post(analyst, `${base()}/reports/import-history`, {
      format: 'csv',
      content: HISTORY,
      label: 'Q3-Q4 clinic history',
    }).expect(403);
    replay = (
      (
        await post(marketer, `${base()}/reports/import-history`, {
          format: 'csv',
          content: HISTORY,
          label: 'Q3-Q4 clinic history',
        }).expect(201)
      ).body as { data: IntelReportView }
    ).data;
    expect(replay).toMatchObject({
      source: 'historical_import',
      label: 'Q3-Q4 clinic history',
      mock: false,
      range: { from: '2026-09-01', to: '2026-10-31' },
      campaigns: 2,
    });
    const shift = replay.recommendations.find((r) => r.action === 'shift_budget');
    expect(shift).toMatchObject({
      subject: { campaignName: 'Cheap Leads' },
      counterpart: { campaignName: 'Qualified Funnel' },
      metric: 'roas',
    });
    expect(shift?.explanation?.risks).toContain('attribution_gap');
    expect(
      replay.recommendations.find((r) => r.action === 'fix_lead_quality')?.subject?.campaignName,
    ).toBe('Cheap Leads');
    const cheap = replay.economics.find((e) => e.campaignName === 'Cheap Leads')?.e;
    const good = replay.economics.find((e) => e.campaignName === 'Qualified Funnel')?.e;
    // Cheaper per lead, far worse per customer.
    expect((cheap?.costPerLead ?? 0) < (good?.costPerLead ?? 0)).toBe(true);
    expect((cheap?.cac ?? 0) > (good?.cac ?? 0)).toBe(true);
    const list = (
      (await analyst.agent.get(`${base()}/reports`).expect(200)).body as {
        data: IntelReportSummary[];
      }
    ).data;
    expect(list[0]).toMatchObject({ source: 'historical_import', label: 'Q3-Q4 clinic history' });
    expect(
      errorCode(
        await post(marketer, `${base()}/reports/import-history`, {
          format: 'csv',
          content: 'campaign,spend\nX,1',
          label: 'bad',
        }).expect(400),
      ),
    ).toBe('VALIDATION_FAILED');
    // Excel works the same way.
    const rows = HISTORY.split('\n')
      .slice(0, 5)
      .map((l) => l.split(','));
    const x = (
      (
        await post(marketer, `${base()}/reports/import-history`, {
          format: 'xlsx',
          content: makeXlsx(rows).toString('base64'),
          label: 'xlsx copy',
        }).expect(201)
      ).body as { data: IntelReportView }
    ).data;
    expect(x.recommendations.map((r) => r.key).sort()).toEqual(
      replay.recommendations.map((r) => r.key).sort(),
    );
  });

  it('keeps every feedback version, uses the latest, and reports accuracy over time', async () => {
    const shift = replay.recommendations.find((r) => r.action === 'shift_budget');
    if (!shift) throw new Error('no shift');
    const fb = (u: TestUser, body: object) =>
      post(u, `${base()}/reports/${replay.id}/feedback`, body);
    await fb(analyst, {
      recommendationKey: shift.key,
      verdict: 'agree',
      reasoning: 'Matches our clinic experience.',
    }).expect(403);
    await fb(marketer, {
      recommendationKey: shift.key,
      verdict: 'agree',
      reasoning: 'short',
    }).expect(400);
    expect(
      errorCode(
        await fb(marketer, {
          recommendationKey: 'nope',
          verdict: 'agree',
          reasoning: 'Unknown recommendation key.',
        }).expect(404),
      ),
    ).toBe('NOT_FOUND');
    const results = await Promise.all([
      fb(marketer, {
        recommendationKey: shift.key,
        verdict: 'partly',
        correctedAction: 'Shift 30%, not 50%, and keep retargeting on.',
        reasoning: 'Direction is right but the move is too large for one week.',
      }),
      fb(owner, {
        recommendationKey: shift.key,
        verdict: 'agree',
        reasoning: 'After review the full shift is justified by attended visits.',
      }),
    ]);
    expect(results.map((r) => r.status)).toEqual([201, 201]);
    const versions = results
      .map((r) => (r.body as { data: RecommendationFeedbackView }).data.version)
      .sort();
    expect(versions).toEqual([1, 2]);
    const history = (
      (await analyst.agent.get(`${base()}/reports/${replay.id}/feedback`).expect(200)).body as {
        data: RecommendationFeedbackView[];
      }
    ).data;
    expect(history.map((h) => h.version)).toEqual([2, 1]);
    const latest = history[0];
    const view = (
      (await analyst.agent.get(`${base()}/reports/${replay.id}`).expect(200)).body as {
        data: IntelReportView;
      }
    ).data;
    expect(view.recommendations.find((r) => r.key === shift.key)?.feedback).toEqual(latest);
    await expect(
      pool.query(`UPDATE recommendation_feedback SET verdict = 'disagree' WHERE company_id = $1`, [
        A.id,
      ]),
    ).rejects.toThrow(/append-only|immutable/);

    // The latest verdict joins the track record of later recommendations of the same kind.
    const again = (
      (
        await post(marketer, `${base()}/reports/import-history`, {
          format: 'csv',
          content: HISTORY,
          label: 'after feedback',
        }).expect(201)
      ).body as { data: IntelReportView }
    ).data;
    // The two concurrent submissions race for version 2: whichever is latest counts.
    expect(again.recommendations.find((r) => r.action === 'shift_budget')?.history).toMatchObject(
      latest?.verdict === 'agree' ? { success: 1 } : { inconclusive: 1, success: 0 },
    );

    const acc = (
      (await analyst.agent.get(`${base()}/accuracy`).expect(200)).body as { data: AccuracyMonth[] }
    ).data;
    const month = acc.at(-1);
    expect(month?.feedback).toEqual({ agree: 1, partly: 1, disagree: 0 });
    expect(month?.agreementRate).toBe(50);

    await outsider.agent.get(`${base()}/accuracy`).expect(403);
    expect(
      errorCode(await outsider.agent.get(`${base(B)}/reports/${replay.id}/feedback`).expect(404)),
    ).toBe('NOT_FOUND');
    const { rows } = await pool.query(
      `SELECT count(*)::int AS n FROM audit_events WHERE company_id = $1 AND action = 'intel.recommendation_feedback'`,
      [A.id],
    );
    expect((rows[0] as { n: number }).n).toBe(2);
  });
});
