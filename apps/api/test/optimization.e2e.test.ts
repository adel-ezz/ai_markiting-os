import type { INestApplication } from '@nestjs/common';
import type pg from 'pg';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  AdConnectionView,
  ExperimentView,
  OptimizationSettingsView,
  PlaybookRuleInput,
  PlaybookRuleView,
  RecommendationView,
  RulePerformance,
} from '@amos/shared';
import { IntegrationsService } from '../src/integrations/integrations.service.js';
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
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);

const alwaysReview: PlaybookRuleInput = {
  name: 'Test: always review',
  kpi: 'impressions',
  mode: 'absolute',
  operator: 'gt',
  threshold: 0,
  minSpend: 0,
  action: 'review',
  rationale: 'Fires on every campaign with impressions (test fixture).',
  enabled: true,
};
const alwaysPause: PlaybookRuleInput = {
  ...alwaysReview,
  name: 'Test: always pause',
  kpi: 'spend',
  minSpend: 1,
  action: 'pause',
  rationale: 'Fires on every campaign with spend (test fixture).',
};

describe('Phase 11: decision engine, feedback loop, autonomy and experiments', () => {
  let app: INestApplication;
  let server: App;
  let pool: pg.Pool;
  let owner: TestUser, marketer: TestUser, viewer: TestUser, outsider: TestUser;
  let A: { id: string }, B: { id: string };
  let connectionId: string;
  const base = (c = A) => `/api/v1/companies/${c.id}/optimization`;
  const send = (u: TestUser, m: 'post' | 'put' | 'delete', p: string, body: object = {}) =>
    u.agent[m](p).set('x-csrf-token', u.csrf).send(body);
  const recs = async (q = '') =>
    (
      (await owner.agent.get(`${base()}/recommendations${q}`).expect(200)).body as {
        data: RecommendationView[];
      }
    ).data;
  const rules = async (u: TestUser = owner) =>
    ((await u.agent.get(`${base()}/rules`).expect(200)).body as { data: PlaybookRuleView[] }).data;
  const settings = async () =>
    (await owner.agent.get(`${base()}/settings`).expect(200)).body as OptimizationSettingsView;

  beforeAll(async () => {
    ({ app, server } = await createTestApp());
    pool = adminPool();
    owner = await registerUser(server, 'opt-owner');
    marketer = await registerUser(server, 'opt-marketer');
    viewer = await registerUser(server, 'opt-viewer');
    outsider = await registerUser(server, 'opt-outsider');
    A = await createCompany(owner, 'Optimise Co');
    B = await createCompany(outsider, 'Other Optimise Co');
    await addMember(owner, A.id, marketer.email, 'marketer');
    await addMember(owner, A.id, viewer.email, 'viewer');
    const start = await send(
      owner,
      'post',
      `/api/v1/companies/${A.id}/integrations/meta/connect`,
    ).expect(200);
    const consent = await owner.agent
      .get(path((start.body as { authorizeUrl: string }).authorizeUrl))
      .expect(302);
    await owner.agent.get(path(consent.headers.location as string)).expect(302);
    connectionId =
      (
        (await owner.agent.get(`/api/v1/companies/${A.id}/integrations/connections`).expect(200))
          .body as {
          data: AdConnectionView[];
        }
      ).data[0]?.id ?? '';
    await send(
      owner,
      'post',
      `/api/v1/companies/${A.id}/integrations/connections/${connectionId}/sync`,
      {
        from: daysAgo(15),
        to: daysAgo(1),
      },
    ).expect(200);
    await send(owner, 'put', `/api/v1/companies/${A.id}/spend-controls`, {
      currency: 'USD',
      committedBudgetLimit: 100000,
      maxDailyBudget: 5000,
      requireSeparateApprover: false,
      version: 0,
    }).expect(200);
  });
  afterAll(async () => {
    await pool.end();
    await app.close();
  });

  it('seeds the starter playbook exactly once and enforces RBAC', async () => {
    const [a, b] = await Promise.all([rules(), rules(viewer)]);
    expect(a).toHaveLength(7);
    expect(b.map((r) => r.id).sort()).toEqual(a.map((r) => r.id).sort());
    expect(a.every((r) => r.source === 'starter' && r.rationale.length > 10)).toBe(true);
    expect(errorCode(await send(viewer, 'post', `${base()}/rules`, alwaysReview))).toBe(
      'FORBIDDEN',
    );
    expect((await outsider.agent.get(`${base()}/rules`)).status).toBe(403);
    expect(
      errorCode(
        await send(marketer, 'put', `${base()}/settings`, {
          lookbackDays: 7,
          autoApplyEnabled: true,
          maxAutoActionsPerDay: 3,
          version: 0,
        }),
      ),
    ).toBe('FORBIDDEN');
    expect(
      errorCode(
        await send(owner, 'post', `${base()}/rules`, {
          ...alwaysReview,
          action: 'increase_budget',
        }),
      ),
    ).toBe('VALIDATION_FAILED');
    await send(marketer, 'post', `${base()}/rules`, alwaysReview).expect(201);
  });

  it('produces explainable recommendations; runs are idempotent and expire stale ones', async () => {
    const r1 = (await send(marketer, 'post', `${base()}/run`).expect(200)).body as {
      created: number;
      autoApplied: number;
    };
    expect(r1.created).toBeGreaterThan(0);
    expect(r1.autoApplied).toBe(0); // autonomy level 0
    const open = await recs('?status=open');
    const review = open.find((r) => r.ruleName === alwaysReview.name);
    expect(review).toMatchObject({
      action: 'review',
      mock: true,
      rationale: alwaysReview.rationale,
    });
    expect(review?.evidence).toMatchObject({ kpi: 'impressions', operator: 'gt', threshold: 0 });
    expect(review?.evidence.value).toBeGreaterThan(0);
    const r2 = (await send(owner, 'post', `${base()}/run`).expect(200)).body as { created: number };
    expect(r2.created).toBe(0);
    // Disabling the rule expires its open recommendations on the next run.
    const rule = (await rules()).find((r) => r.name === alwaysReview.name);
    if (!rule) throw new Error('rule missing');
    const { id, version } = rule;
    const body: PlaybookRuleInput = {
      name: rule.name,
      kpi: rule.kpi,
      mode: rule.mode,
      operator: rule.operator,
      threshold: rule.threshold,
      minSpend: rule.minSpend,
      action: rule.action,
      rationale: rule.rationale,
      enabled: rule.enabled,
    };
    await send(owner, 'put', `${base()}/rules/${id}`, {
      version,
      rule: { ...body, enabled: false },
    }).expect(200);
    expect(
      errorCode(await send(owner, 'put', `${base()}/rules/${id}`, { version, rule: body })),
    ).toBe('VERSION_CONFLICT');
    await send(owner, 'post', `${base()}/run`).expect(200);
    expect((await recs('?status=expired')).some((r) => r.ruleId === id)).toBe(true);
    await send(owner, 'put', `${base()}/rules/${id}`, {
      version: version + 1,
      rule: { ...body, enabled: true },
    }).expect(200);
  });

  it('accepting a pause creates an approval once; concurrent decisions do not double-act', async () => {
    await send(owner, 'post', `${base()}/rules`, alwaysPause).expect(201);
    await send(owner, 'post', `${base()}/run`).expect(200);
    const [pause] = (await recs('?status=open')).filter((r) => r.action === 'pause');
    if (!pause) throw new Error('no pause recommendation');
    const results = await Promise.all([
      send(owner, 'post', `${base()}/recommendations/${pause.id}/accept`, {}),
      send(marketer, 'post', `${base()}/recommendations/${pause.id}/dismiss`, {}),
    ]);
    const codes = results.map((r) => r.status);
    expect(codes.filter((c) => c === 409)).toHaveLength(1); // exactly one decision wins
    expect(codes.some((c) => c === 200 || c === 204)).toBe(true);
    const after = (await recs()).find((r) => r.id === pause.id);
    expect(['accepted', 'dismissed']).toContain(after?.status);
    if (after?.status === 'accepted') {
      expect(after.approvalId).not.toBeNull();
      const { rows } = await pool.query<{ n: string }>(
        `SELECT count(*) n FROM approvals WHERE id=$1 AND status='pending'`,
        [after.approvalId],
      );
      expect(Number(rows[0]?.n)).toBe(1);
    }
    await send(owner, 'post', `${base()}/recommendations/${pause.id}/feedback`, {
      useful: true,
      note: 'Good call',
    }).expect(204);
  });

  it('budget recommendations need a new budget; failures re-open the recommendation', async () => {
    const budgetRule = {
      ...alwaysPause,
      name: 'Test: always scale',
      action: 'increase_budget' as const,
      actionPercent: 10,
    };
    await send(owner, 'post', `${base()}/rules`, budgetRule).expect(201);
    await send(owner, 'post', `${base()}/run`).expect(200);
    const [scale] = (await recs('?status=open')).filter(
      (r) => r.action === 'increase_budget' && r.ruleName === budgetRule.name,
    );
    if (!scale) throw new Error('no budget recommendation');
    expect(
      errorCode(await send(owner, 'post', `${base()}/recommendations/${scale.id}/accept`, {})),
    ).toBe('VALIDATION_FAILED');
    expect((await recs()).find((r) => r.id === scale.id)?.status).toBe('open');
    // Marketers cannot request spend increases (no spend:approve): denied, re-opened.
    expect(
      errorCode(
        await send(marketer, 'post', `${base()}/recommendations/${scale.id}/accept`, {
          dailyBudget: 50,
        }),
      ),
    ).toBe('FORBIDDEN');
    expect((await recs()).find((r) => r.id === scale.id)?.status).toBe('open');
    const ok = (
      await send(owner, 'post', `${base()}/recommendations/${scale.id}/accept`, {
        dailyBudget: 50,
      }).expect(200)
    ).body as RecommendationView;
    expect(ok.approvalId).not.toBeNull(); // a spend increase is never applied directly
  });

  it('autonomy: auto-pauses only at level 3 with auto-apply on, capped per day, never during an emergency stop', async () => {
    const run = async () =>
      ((await send(owner, 'post', `${base()}/run`).expect(200)).body as { autoApplied: number })
        .autoApplied;
    // Expire everything so the pause rule fires afresh.
    await pool.query(
      `UPDATE recommendations SET status='expired' WHERE company_id=$1 AND status='open'`,
      [A.id],
    );
    await send(owner, 'put', `${base()}/settings`, {
      lookbackDays: 14,
      autoApplyEnabled: true,
      maxAutoActionsPerDay: 1,
      version: (await settings()).version,
    }).expect(200);
    await pool.query('UPDATE companies SET autonomy_level=2 WHERE id=$1', [A.id]);
    expect((await settings()).effectiveAutoApply).toBe(false);
    expect(await run()).toBe(0);

    await pool.query(
      `UPDATE recommendations SET status='expired' WHERE company_id=$1 AND status='open'`,
      [A.id],
    );
    await pool.query('UPDATE companies SET autonomy_level=3 WHERE id=$1', [A.id]);
    await send(owner, 'post', `/api/v1/companies/${A.id}/spend-controls/emergency-stop`, {
      reason: 'Test',
    }).expect(200);
    expect(await run()).toBe(0);
    await send(
      owner,
      'post',
      `/api/v1/companies/${A.id}/spend-controls/emergency-stop/clear`,
    ).expect(200);

    await pool.query(
      `UPDATE recommendations SET status='expired' WHERE company_id=$1 AND status='open'`,
      [A.id],
    );
    expect(await run()).toBe(1); // several campaigns qualify; the daily cap allows one
    const applied = (await recs('?status=applied')).filter((r) => r.decidedBy === 'auto');
    expect(applied).toHaveLength(1);
    expect(applied[0]?.action).toBe('pause');
    expect(applied[0]?.confidence).toBe('high');
    const { rows } = await pool.query<{ n: string }>(
      `SELECT count(*) n FROM audit_events WHERE company_id=$1 AND action='optimization.auto_apply'`,
      [A.id],
    );
    expect(Number(rows[0]?.n)).toBe(1);
    await pool.query(
      `UPDATE recommendations SET status='expired' WHERE company_id=$1 AND status='open'`,
      [A.id],
    );
    expect(await run()).toBe(0); // cap reached for today
    await pool.query('UPDATE companies SET autonomy_level=0 WHERE id=$1', [A.id]);
  });

  it('reports rule performance from decisions and feedback', async () => {
    const perf = (
      (await viewer.agent.get(`${base()}/performance`).expect(200)).body as {
        data: RulePerformance[];
      }
    ).data;
    const pause = perf.find((p) => p.name === alwaysPause.name);
    expect(pause?.fired).toBeGreaterThan(0);
    expect(
      (pause?.accepted ?? 0) + (pause?.applied ?? 0) + (pause?.dismissed ?? 0),
    ).toBeGreaterThan(0);
  });

  it('live ad accounts cannot be changed (except pausing) until the owner enables live writes', async () => {
    await pool.query(`UPDATE ad_connections SET mode='live' WHERE id=$1`, [connectionId]);
    const svc = app.get(IntegrationsService);
    const actor = { companyId: A.id, userId: owner.id };
    await expect(svc.setExternalStatus(actor, connectionId, 'any', 'active')).rejects.toMatchObject(
      {
        code: 'LIVE_AD_WRITES_DISABLED',
      },
    );
    await expect(
      svc.createExternalCampaign(actor, connectionId, {
        name: 'x',
        objective: 'sales',
        dailyBudgetMicros: 1,
      }),
    ).rejects.toMatchObject({ code: 'LIVE_AD_WRITES_DISABLED' });
    // Pausing passes the live-writes gate; with no developer app enabled on this installation it
    // then stops at the adapter lookup (the full live path is covered in ad-live.e2e.test.ts).
    await expect(svc.setExternalStatus(actor, connectionId, 'any', 'paused')).rejects.toMatchObject(
      { code: 'INTEGRATION_NOT_CONFIGURED' },
    );
    await pool.query(`UPDATE ad_connections SET mode='mock' WHERE id=$1`, [connectionId]);
  });

  it('experiments: significance-aware analysis, own connections only, single decision', async () => {
    const campaigns = (
      await pool.query<{ campaign_id: string }>(
        `SELECT DISTINCT campaign_id FROM ad_insights WHERE connection_id=$1 ORDER BY 1 LIMIT 2`,
        [connectionId],
      )
    ).rows.map((r) => r.campaign_id);
    const body = {
      name: 'Creative A vs B',
      hypothesis: 'The video creative earns a higher CTR than the static image.',
      metric: 'ctr',
      variants: campaigns.map((c, i) => ({ label: i ? 'B' : 'A', connectionId, campaignId: c })),
      from: daysAgo(15),
      to: daysAgo(1),
    };
    const e = (await send(marketer, 'post', `${base()}/experiments`, body).expect(201))
      .body as ExperimentView;
    expect(e.mock).toBe(true);
    expect(e.analysis.variants).toHaveLength(2);
    expect(e.analysis.variants[0]?.verdict).toMatch(/control|insufficient_data/);
    expect(['better', 'worse', 'inconclusive', 'insufficient_data']).toContain(
      e.analysis.variants[1]?.verdict,
    );
    expect(
      errorCode(
        await send(owner, 'post', `${base()}/experiments`, {
          ...body,
          variants: [body.variants[0], body.variants[0]],
        }),
      ),
    ).toBe('VALIDATION_FAILED');
    const otherConn = await send(
      outsider,
      'post',
      `/api/v1/companies/${B.id}/optimization/experiments`,
      body,
    );
    expect(otherConn.status).toBe(404); // A's connection is invisible to B (RLS)
    await send(owner, 'post', `${base()}/experiments/${e.id}/decision`, {
      status: 'completed',
      decision: 'Ship B',
    }).expect(200);
    expect(
      errorCode(
        await send(owner, 'post', `${base()}/experiments/${e.id}/decision`, {
          status: 'stopped',
          decision: '',
        }),
      ),
    ).toBe('CONFLICT');
  });

  it('exports and imports a playbook (expertise is portable between companies)', async () => {
    const exp = (await owner.agent.get(`${base()}/rules/export`).expect(200)).body as {
      format: string;
      rules: PlaybookRuleInput[];
    };
    expect(exp.format).toBe('amos-playbook/1');
    const res = await send(outsider, 'post', `${base(B)}/rules/import`, {
      rules: exp.rules,
    }).expect(200);
    expect((res.body as { imported: number }).imported).toBe(exp.rules.length);
    const bRules = (
      (await outsider.agent.get(`${base(B)}/rules`).expect(200)).body as {
        data: PlaybookRuleView[];
      }
    ).data;
    expect(bRules.filter((r) => r.source === 'import')).toHaveLength(exp.rules.length);
    expect(
      errorCode(
        await send(outsider, 'post', `${base(B)}/rules/import`, { rules: [{ name: 'x' }] }),
      ),
    ).toBe('VALIDATION_FAILED');
  });
});
