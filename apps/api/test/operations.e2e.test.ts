/**
 * Phase 22 (ADR-0035): ad-level insights, monitoring signals, stored daily action plans with
 * alerts and scheduling, the change log and approval-gated rollback. Mock connection and
 * controlled synthetic insights only; nothing reaches a real ad platform.
 */
import type { INestApplication } from '@nestjs/common';
import type pg from 'pg';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  ActionPlanSummary,
  ActionPlanView,
  AdChangeView,
  AdConnectionView,
  AdEntityView,
  OpsSignal,
  PlanItem,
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

describe('Phase 22: autonomous operations', () => {
  let app: INestApplication;
  let server: App;
  let pool: pg.Pool;
  let owner: TestUser, marketer: TestUser, analyst: TestUser, outsider: TestUser;
  let A: { id: string }, B: { id: string };
  let meta: AdConnectionView;
  const ops = (c = A) => `/api/v1/companies/${c.id}/operations`;
  const integ = '/api/v1/companies/{id}/integrations';
  const intg = () => integ.replace('{id}', A.id);
  const post = (u: TestUser, p: string, body: object = {}) =>
    u.agent.post(p).set('x-csrf-token', u.csrf).send(body);
  const decide = (id: string) =>
    post(owner, `/api/v1/companies/${A.id}/approvals/${id}/decision`, { decision: 'approve' });
  const changes = async () =>
    ((await analyst.agent.get(`${intg()}/changes`).expect(200)).body as { data: AdChangeView[] })
      .data;

  beforeAll(async () => {
    ({ app, server } = await createTestApp());
    pool = adminPool();
    owner = await registerUser(server, 'p22-owner');
    marketer = await registerUser(server, 'p22-marketer');
    analyst = await registerUser(server, 'p22-analyst');
    outsider = await registerUser(server, 'p22-outsider');
    A = await createCompany(owner, 'P22 Co');
    B = await createCompany(outsider, 'P22 Other');
    await addMember(owner, A.id, marketer.email, 'marketer');
    await addMember(owner, A.id, analyst.email, 'analyst');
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
    const start = await post(owner, `${intg()}/meta/connect`).expect(200);
    const consent = await owner.agent
      .get(path((start.body as { authorizeUrl: string }).authorizeUrl))
      .expect(302);
    await owner.agent.get(path(consent.headers.location as string)).expect(302);
    meta = (
      (await owner.agent.get(`${intg()}/connections`).expect(200)).body as {
        data: AdConnectionView[];
      }
    ).data[0] as AdConnectionView;
    await post(owner, `${intg()}/connections/${meta.id}/sync`, {
      from: iso(new Date(Date.now() - 13 * DAY)),
      to: iso(new Date()),
    }).expect(200);
    // A steady lead campaign whose spend jumps 5x with no leads today (controlled synthetic).
    for (let i = 13; i >= 0; i--)
      await pool.query(
        `INSERT INTO ad_insights (company_id, connection_id, platform, mock, campaign_id, campaign_name,
           objective, day, currency, impressions, reach, clicks, leads, spend_micros)
         VALUES ($1,$2,'meta',true,'spiky','Spiky leads','lead_generation',$3,'USD',10000,6000,200,$4,$5)`,
        [
          A.id,
          meta.id,
          iso(new Date(Date.now() - i * DAY)),
          i === 0 ? 0 : 10,
          (i === 0 ? 500 : 100) * 1e6,
        ],
      );
  });
  afterAll(async () => {
    await pool.end();
    await app.close();
  });

  it('stores ad-level insights and flags the fatiguing creative, not its steady sibling', async () => {
    const { rows } = await pool.query(
      `SELECT count(DISTINCT ad_id)::int n FROM ad_level_insights WHERE company_id = $1`,
      [A.id],
    );
    expect((rows[0] as { n: number }).n).toBeGreaterThan(0);
    const p = (
      (await analyst.agent.get(`${ops()}/preview`).expect(200)).body as {
        data: { signals: OpsSignal[]; items: PlanItem[]; mock: boolean };
      }
    ).data;
    expect(p.mock).toBe(true);
    const fatigue = p.signals.filter((s) => s.kind === 'creative_fatigue');
    expect(fatigue.length).toBeGreaterThan(0);
    expect(fatigue.every((s) => s.adId?.endsWith('-ad1') && s.mock)).toBe(true);
    expect(p.items.some((i) => i.action === 'rotate_creative' && i.requires === 'approval')).toBe(
      true,
    );
    const spike = p.signals.find((s) => s.campaignId === 'spiky' && s.kind === 'spend_spike');
    expect(spike).toMatchObject({ severity: 'critical', value: 500, baseline: 100 });
    expect(p.signals.some((s) => s.campaignId === 'spiky' && s.kind === 'results_drop')).toBe(true);
  });

  it('stores the daily plan, alerts managers, schedules monitoring and stays immutable', async () => {
    await post(analyst, `${ops()}/plans`).expect(403);
    const plan = (
      (await post(marketer, `${ops()}/plans`).expect(201)).body as { data: ActionPlanView }
    ).data;
    expect(plan).toMatchObject({ trigger: 'manual', mock: true });
    expect(plan.items[0]).toMatchObject({ priority: 1, campaignId: 'spiky' });
    const { rows: notes } = await pool.query(
      `SELECT params FROM notifications WHERE company_id = $1 AND kind = 'operations_alert'`,
      [A.id],
    );
    expect(notes.length).toBeGreaterThan(0);
    const { rows: jobs } = await pool.query(
      `SELECT 1 FROM scheduled_jobs WHERE company_id = $1 AND kind = 'operations_monitor'`,
      [A.id],
    );
    expect(jobs.length).toBe(1);
    await expect(
      pool.query(`UPDATE action_plans SET mock = false WHERE id = $1`, [plan.id]),
    ).rejects.toThrow(/append-only/);

    // The daily job builds the next plan by itself.
    await pool.query(
      `UPDATE scheduled_jobs SET run_at = now() - interval '1 minute' WHERE company_id = $1 AND kind = 'operations_monitor'`,
      [A.id],
    );
    while ((await app.get(JobsService).runDue()) > 0);
    const list = (
      (await analyst.agent.get(`${ops()}/plans`).expect(200)).body as {
        data: ActionPlanSummary[];
      }
    ).data;
    expect(list.map((p) => p.trigger)).toEqual(['schedule', 'manual']);
    expect(list[0]?.critical).toBeGreaterThan(0);
    const again = (
      (await analyst.agent.get(`${ops()}/plans/${plan.id}`).expect(200)).body as {
        data: ActionPlanView;
      }
    ).data;
    expect(again).toEqual(plan);

    await outsider.agent.get(`${ops()}/plans`).expect(403);
    expect(errorCode(await outsider.agent.get(`${ops(B)}/plans/${plan.id}`).expect(404))).toBe(
      'NOT_FOUND',
    );
  });

  it('records each applied change with its prior state and rolls it back through approval', async () => {
    const tree = (
      (await owner.agent.get(`${intg()}/connections/${meta.id}/structure`).expect(200)).body as {
        data: AdEntityView[];
      }
    ).data;
    const camp = tree.find((e) => e.level === 'campaign' && e.status === 'active');
    if (!camp) throw new Error('no active campaign');
    const req = await post(marketer, `${intg()}/connections/${meta.id}/actions`, {
      action: 'set_status',
      campaignId: camp.id,
      status: 'paused',
    }).expect(202);
    await decide((req.body as { approvalId: string }).approvalId).expect(201);
    const [paused] = await changes();
    expect(paused).toMatchObject({
      entityId: camp.id,
      entityName: camp.name,
      change: { status: 'paused' },
      before: { status: 'active' },
      applied: true,
      mock: true,
      rollback: null,
      reverse: { action: 'set_status', campaignId: camp.id, status: 'active' },
    });
    if (!paused) throw new Error('no change');

    await post(analyst, `${intg()}/changes/${paused.id}/rollback`).expect(403);
    await post(
      outsider,
      `/api/v1/companies/${B.id}/integrations/changes/${paused.id}/rollback`,
    ).expect(404);
    const rb = await post(marketer, `${intg()}/changes/${paused.id}/rollback`).expect(202);
    const rbId = (rb.body as { approvalId: string }).approvalId;
    expect(
      errorCode(await post(marketer, `${intg()}/changes/${paused.id}/rollback`).expect(409)),
    ).toBe('CONFLICT');
    await decide(rbId).expect(201);
    const [resumed, original] = await changes();
    expect(resumed).toMatchObject({
      change: { status: 'active' },
      rollbackOf: paused.id,
      reverse: { unavailable: 'is_rollback' },
    });
    expect(original?.rollback).toEqual({ approvalId: rbId, status: 'executed' });
    const after = (
      (await owner.agent.get(`${intg()}/connections/${meta.id}/structure`).expect(200)).body as {
        data: AdEntityView[];
      }
    ).data;
    expect(after.find((e) => e.id === camp.id)?.status).toBe('active');

    // Budget changes roll back to the recorded previous budget.
    const bud = await post(owner, `${intg()}/connections/${meta.id}/actions`, {
      action: 'set_daily_budget',
      campaignId: camp.id,
      dailyBudget: 80,
    }).expect(202);
    await decide((bud.body as { approvalId: string }).approvalId).expect(201);
    const [raised] = await changes();
    expect(raised).toMatchObject({
      change: { dailyBudget: 80 },
      reverse: { action: 'set_daily_budget', dailyBudget: camp.dailyBudget },
    });
    await expect(
      pool.query(`UPDATE ad_changes SET applied = false WHERE id = $1`, [paused.id]),
    ).rejects.toThrow(/append-only/);
    const { rows } = await pool.query(
      `SELECT 1 FROM audit_events WHERE company_id = $1 AND action = 'integration.rollback_request'`,
      [A.id],
    );
    expect(rows.length).toBe(1);
  });

  it('explains every plan item, escalates persistent critical signals and refuses conflicting changes', async () => {
    const plan = (
      (await post(marketer, `${ops()}/plans`).expect(201)).body as { data: ActionPlanView }
    ).data;
    for (const item of plan.items) {
      expect(['high', 'medium', 'low']).toContain(item.confidence);
      expect(item.impact.kind).toBeTruthy();
      expect(Array.isArray(item.risks)).toBe(true);
    }
    const spike = plan.items.find((i) => i.action === 'check_spend_spike');
    expect(spike?.impact).toMatchObject({ kind: 'protect_budget', currency: 'USD' });
    expect(spike?.impact.amount).toBeGreaterThan(0);
    expect(spike?.risks).toContain('synthetic_data');

    // Escalation: the same critical signal in yesterday's plan also alerts owners/admins.
    const yesterday = iso(new Date(Date.now() - DAY));
    const crit = plan.signals.filter((x) => x.severity === 'critical');
    expect(crit.length).toBeGreaterThan(0);
    await pool.query(
      `INSERT INTO action_plans (company_id, day, mock, signals, items, trigger)
       VALUES ($1, $2, true, $3::jsonb, '[]'::jsonb, 'schedule')`,
      [A.id, yesterday, JSON.stringify(crit)],
    );
    await post(marketer, `${ops()}/plans`).expect(201);
    const { rows: esc } = await pool.query(
      `SELECT n.params FROM notifications n JOIN users u ON u.id = n.user_id
        WHERE n.company_id = $1 AND n.kind = 'operations_escalation' AND u.email = $2`,
      [A.id, owner.email],
    );
    expect(esc.length).toBe(1);
    expect((esc[0] as { params: { persistent: number } }).params.persistent).toBe(crit.length);
    const { rows: none } = await pool.query(
      `SELECT 1 FROM notifications n JOIN users u ON u.id = n.user_id
        WHERE n.company_id = $1 AND n.kind = 'operations_escalation' AND u.email = $2`,
      [A.id, marketer.email],
    );
    expect(none.length).toBe(0);

    // Conflict prevention: concurrent requests for one entity yield exactly one approval.
    const tree = (
      (await owner.agent.get(`${intg()}/connections/${meta.id}/structure`).expect(200)).body as {
        data: AdEntityView[];
      }
    ).data;
    const target = tree.filter((e) => e.level === 'campaign').at(-1);
    if (!target) throw new Error('no campaign');
    const results = await Promise.all([
      post(marketer, `${intg()}/connections/${meta.id}/actions`, {
        action: 'set_status',
        campaignId: target.id,
        status: 'paused',
      }),
      post(owner, `${intg()}/connections/${meta.id}/actions`, {
        action: 'set_status',
        campaignId: target.id,
        status: 'paused',
      }),
      post(marketer, `${intg()}/connections/${meta.id}/actions`, {
        action: 'set_status',
        campaignId: target.id,
        status: 'paused',
      }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([202, 409, 409]);
    expect(results.filter((r) => r.status === 409).map(errorCode)).toEqual([
      'CONFLICT',
      'CONFLICT',
    ]);
    const winner = results.find((r) => r.status === 202);
    // A different kind of change (budget) for the same entity is not a conflict.
    await post(owner, `${intg()}/connections/${meta.id}/actions`, {
      action: 'set_daily_budget',
      campaignId: target.id,
      dailyBudget: 50,
    }).expect(202);
    // Once decided and executed, a new status change for the entity is accepted again.
    await decide((winner?.body as { approvalId: string }).approvalId).expect(201);
    await post(marketer, `${intg()}/connections/${meta.id}/actions`, {
      action: 'set_status',
      campaignId: target.id,
      status: 'active',
    }).expect(202);
  });

  it('enforces an account-level daily budget cap set only by spend approvers', async () => {
    const url = `${intg()}/connections/${meta.id}`;
    await marketer.agent
      .put(`${url}/limits`)
      .set('x-csrf-token', marketer.csrf)
      .send({ maxDailyBudget: 30 })
      .expect(403);
    await owner.agent
      .put(`${url}/limits`)
      .set('x-csrf-token', owner.csrf)
      .send({ maxDailyBudget: -1 })
      .expect(400);
    const set = await owner.agent
      .put(`${url}/limits`)
      .set('x-csrf-token', owner.csrf)
      .send({ maxDailyBudget: 30 })
      .expect(200);
    expect((set.body as AdConnectionView).maxDailyBudget).toBe(30);
    const tree = (
      (await owner.agent.get(`${url}/structure`).expect(200)).body as { data: AdEntityView[] }
    ).data;
    const camp = tree.find((e) => e.level === 'campaign');
    if (!camp) throw new Error('no campaign');
    // 50 is within the company limit (100) but above the account cap (30).
    expect(
      errorCode(
        await post(owner, `${url}/actions`, {
          action: 'set_daily_budget',
          campaignId: camp.id,
          dailyBudget: 50,
        }).expect(422),
      ),
    ).toBe('SPEND_LIMIT_EXCEEDED');
    await owner.agent
      .put(`${url}/limits`)
      .set('x-csrf-token', owner.csrf)
      .send({ maxDailyBudget: null })
      .expect(200);
    const { rows } = await pool.query(
      `SELECT metadata FROM audit_events WHERE company_id = $1 AND action = 'integration.limits' ORDER BY created_at`,
      [A.id],
    );
    expect(rows.map((r: { metadata: { after: number | null } }) => r.metadata.after)).toEqual([
      30,
      null,
    ]);
  });
});
