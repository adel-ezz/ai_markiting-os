import type { INestApplication } from '@nestjs/common';
import type pg from 'pg';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  AdConnectionView,
  CampaignView,
  ResourceRecord,
  SpendControlsView,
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

const hour = 3_600_000;
const path = (url: string) => {
  const u = new URL(url);
  return `${u.pathname}${u.search}`;
};

describe('Phase 08: campaigns, spend limits, approvals, emergency stop, scheduling', () => {
  let app: INestApplication;
  let server: App;
  let pool: pg.Pool;
  let llm: MockLlmProvider;
  let scheduler: JobsService;
  let owner: TestUser,
    manager: TestUser,
    marketer: TestUser,
    creative: TestUser,
    outsider: TestUser;
  let A: { id: string }, B: { id: string };
  let connectionId: string, approvedCreative: string, draftCreative: string;
  let controlsVersion = 0;
  const base = (c = A) => `/api/v1/companies/${c.id}`;
  const send = (u: TestUser, method: 'post' | 'put', p: string, body: object = {}) =>
    u.agent[method](p).set('x-csrf-token', u.csrf).send(body);
  const post = (u: TestUser, p: string, body: object = {}) => send(u, 'post', p, body);
  const decide = (u: TestUser, approvalId: string, decision = 'approve') =>
    post(u, `${base()}/approvals/${approvalId}/decision`, { decision });

  async function connectMeta(u: TestUser, company: { id: string }) {
    const start = await post(u, `${base(company)}/integrations/meta/connect`).expect(200);
    const consent = await u.agent
      .get(path((start.body as { authorizeUrl: string }).authorizeUrl))
      .expect(302);
    await u.agent.get(path(consent.headers.location as string)).expect(302);
    const list = (
      (await u.agent.get(`${base(company)}/integrations/connections`).expect(200)).body as {
        data: AdConnectionView[];
      }
    ).data;
    const conn = list.find((c) => c.status === 'active');
    if (!conn) throw new Error('no connection');
    return conn.id;
  }

  async function makeCreative(name: string, approve: boolean) {
    llm.reset();
    llm.enqueue({ content: 'Brew better mornings.' });
    const set = (
      await post(creative, `${base()}/creative/copy/generate`, {
        name: `${name} copy`,
        channel: 'instagram',
        format: 'caption',
        brief: 'Morning coffee for busy people',
        variants: 1,
      }).expect(201)
    ).body as ResourceRecord;
    const img = (
      (await post(creative, `${base()}/creative/images/generate`, { prompt: 'Mug' }).expect(201))
        .body as { assets: { id: string }[] }
    ).assets[0];
    const c = (
      await post(creative, `${base()}/creative/creatives/compose`, {
        name,
        copySetId: set.id,
        variantIndex: 0,
        imageAssetId: img?.id,
      }).expect(201)
    ).body as ResourceRecord;
    if (!approve) return c.id;
    const patch = (status: string, version: number) =>
      owner.agent
        .patch(`${base()}/resources/creative/${c.id}`)
        .set('x-csrf-token', owner.csrf)
        .send({ status, version });
    const r = (await patch('in_review', 1).expect(200)).body as ResourceRecord;
    await post(owner, `${base()}/creative/creatives/${c.id}/qc`, {
      manual: {
        rightsCleared: true,
        claimsVerified: true,
        previewedOnPlacement: true,
        targetingAppropriate: true,
      },
    }).expect(201);
    await patch('approved', r.version).expect(200);
    return c.id;
  }

  const draft = (over: Record<string, unknown> = {}) => ({
    name: 'Spring leads',
    objective: 'lead_generation',
    connectionId,
    creativeIds: [approvedCreative],
    dailyBudget: 50,
    totalBudget: 500,
    ...over,
  });
  async function createCampaign(u: TestUser, over: Record<string, unknown> = {}) {
    const res = await post(u, `${base()}/campaigns`, draft(over));
    if (res.status !== 201) throw new Error(`create failed: ${JSON.stringify(res.body)}`);
    return res.body as CampaignView;
  }
  const submit = (u: TestUser, c: CampaignView) =>
    post(u, `${base()}/campaigns/${c.id}/submit`, { version: c.version });
  async function getCampaign(id: string) {
    return (await owner.agent.get(`${base()}/campaigns/${id}`).expect(200)).body as CampaignView;
  }
  async function setControls(over: Record<string, unknown> = {}) {
    const v = (
      await send(owner, 'put', `${base()}/spend-controls`, {
        currency: 'USD',
        committedBudgetLimit: 1000,
        maxDailyBudget: 100,
        requireSeparateApprover: false,
        version: controlsVersion,
        ...over,
      }).expect(200)
    ).body as SpendControlsView;
    controlsVersion = v.version;
    return v;
  }

  beforeAll(async () => {
    ({ app, server } = await createTestApp());
    pool = adminPool();
    llm = app.get(ProviderRegistry).resolve('mock', 'mock-small').provider as MockLlmProvider;
    scheduler = app.get(JobsService);
    owner = await registerUser(server, 'cmp-owner');
    manager = await registerUser(server, 'cmp-manager');
    marketer = await registerUser(server, 'cmp-marketer');
    creative = await registerUser(server, 'cmp-creative');
    outsider = await registerUser(server, 'cmp-outsider');
    A = await createCompany(owner, 'Campaign Co');
    B = await createCompany(outsider, 'Elsewhere Co');
    await addMember(owner, A.id, manager.email, 'marketing_manager');
    await addMember(owner, A.id, marketer.email, 'marketer');
    await addMember(owner, A.id, creative.email, 'creative');
    connectionId = await connectMeta(owner, A);
    approvedCreative = await makeCreative('Approved ad', true);
    draftCreative = await makeCreative('Draft ad', false);
  });
  afterAll(async () => {
    await pool.end();
    await app.close();
  });

  it('validates drafts and their references', async () => {
    expect(errorCode(await post(creative, `${base()}/campaigns`, draft()))).toBe('FORBIDDEN');
    expect(errorCode(await post(marketer, `${base()}/campaigns`, draft({ totalBudget: 10 })))).toBe(
      'VALIDATION_FAILED',
    );
    expect(errorCode(await post(marketer, `${base()}/campaigns`, draft({ creativeIds: [] })))).toBe(
      'VALIDATION_FAILED',
    );
    const foreignConn = await connectMeta(outsider, B);
    expect(
      errorCode(await post(marketer, `${base()}/campaigns`, draft({ connectionId: foreignConn }))),
    ).toBe('NOT_FOUND');
    const c = await createCampaign(marketer);
    expect(c).toMatchObject({
      status: 'draft',
      mode: 'mock',
      currency: 'USD',
      dailyBudgetMicros: 50e6,
    });
    expect(errorCode(await outsider.agent.get(`${base()}/campaigns/${c.id}`))).toBe(
      'TENANT_ACCESS_DENIED',
    );
    const other = (await outsider.agent.get(`${base(B)}/campaigns`).expect(200)).body as {
      data: CampaignView[];
    };
    expect(other.data).toEqual([]);
  });

  it('refuses to spend until limits are configured (fail closed)', async () => {
    const c = await createCampaign(marketer);
    expect(errorCode(await submit(marketer, c))).toBe('SPEND_LIMIT_EXCEEDED');
    const view = (await marketer.agent.get(`${base()}/spend-controls`).expect(200))
      .body as SpendControlsView;
    expect(view.configured).toBe(false);
    expect(
      errorCode(
        await send(marketer, 'put', `${base()}/spend-controls`, {
          currency: 'USD',
          committedBudgetLimit: 1,
          maxDailyBudget: 1,
          requireSeparateApprover: false,
          version: 0,
        }),
      ),
    ).toBe('FORBIDDEN');
    await setControls();
    expect(
      errorCode(
        await send(owner, 'put', `${base()}/spend-controls`, {
          currency: 'USD',
          committedBudgetLimit: 1,
          maxDailyBudget: 1,
          requireSeparateApprover: false,
          version: 0,
        }),
      ),
    ).toBe('VERSION_CONFLICT');
  });

  it('only approved creatives can be submitted', async () => {
    const c = await createCampaign(marketer, { creativeIds: [approvedCreative, draftCreative] });
    expect(errorCode(await submit(marketer, c))).toBe('CREATIVE_NOT_APPROVED');
  });

  it('enforces the daily cap and the committed-budget limit, also under concurrency', async () => {
    const big = await createCampaign(marketer, { dailyBudget: 150, totalBudget: 300 });
    expect(errorCode(await submit(marketer, big))).toBe('SPEND_LIMIT_EXCEEDED');
    const x = await createCampaign(marketer, { name: 'Xx', totalBudget: 600 });
    const y = await createCampaign(marketer, { name: 'Yy', totalBudget: 600 });
    const results = await Promise.all([submit(marketer, x), submit(marketer, y)]);
    const codes = results.map((r) => r.status).sort();
    expect(codes).toEqual([200, 422]);
    const loser = results.find((r) => r.status === 422);
    expect(errorCode(loser ?? { body: {} })).toBe('SPEND_LIMIT_EXCEEDED');
    const controls = (await owner.agent.get(`${base()}/spend-controls`).expect(200))
      .body as SpendControlsView;
    expect(controls.committedMicros).toBe(600e6);
    // Clean up: withdraw the pending one so later tests have room.
    const winner = (await getCampaign(x.id)).status === 'pending_approval' ? x : y;
    await post(marketer, `${base()}/campaigns/${winner.id}/withdraw`).expect(200);
    expect((await getCampaign(winner.id)).status).toBe('draft');
  });

  it('launches only through a recorded approval, re-validated at execution, exactly once', async () => {
    const c = await createCampaign(marketer, { name: 'Launch me' });
    const pending = (await submit(marketer, c).expect(200)).body as CampaignView;
    expect(pending.status).toBe('pending_approval');
    expect(pending.approvalId).toBeTruthy();
    const approvalId = pending.approvalId ?? '';
    // Cannot be edited while pending.
    expect(
      errorCode(
        await send(
          marketer,
          'put',
          `${base()}/campaigns/${c.id}`,
          draft({ version: pending.version }),
        ),
      ),
    ).toBe('INVALID_STATUS_TRANSITION');
    // A marketer cannot approve spend.
    expect(errorCode(await decide(marketer, approvalId))).toBe('FORBIDDEN');
    const ok = (await decide(manager, approvalId).expect(201)).body as {
      status: string;
      outcome: { output: { status: string; externalCampaignId: string } };
    };
    expect(ok.status).toBe('executed');
    expect(ok.outcome.output.externalCampaignId).toMatch(/^mock_cmp_/);
    expect(errorCode(await decide(manager, approvalId))).toBe('APPROVAL_NOT_PENDING');
    const live = await getCampaign(c.id);
    expect(live.status).toBe('active');

    // Every launch in the audit trail has an approval behind it.
    const audit = await pool.query<{ action: string }>(
      `select action from audit_events where company_id = $1 and target_id = $2 order by created_at`,
      [A.id, c.id],
    );
    expect(audit.rows.map((r) => r.action)).toEqual(
      expect.arrayContaining(['campaign.create', 'campaign.submit', 'campaign.launch']),
    );
    const approval = await pool.query<{ status: string; action_type: string }>(
      `select status, action_type from approvals where id = $1`,
      [approvalId],
    );
    expect(approval.rows[0]).toEqual({ status: 'executed', action_type: 'campaign_launch' });

    // Pause is direct; resuming needs a new approval.
    const paused = (await post(marketer, `${base()}/campaigns/${c.id}/pause`).expect(200))
      .body as CampaignView;
    expect(paused.status).toBe('paused');
    const resume = (await submit(marketer, paused).expect(200)).body as CampaignView;
    await decide(owner, resume.approvalId ?? '').expect(201);
    expect((await getCampaign(c.id)).status).toBe('active');
  });

  it('applies the four-eyes rule when configured', async () => {
    await setControls({ requireSeparateApprover: true });
    const c = await createCampaign(manager, { name: 'Four eyes', totalBudget: 100 });
    const pending = (await submit(manager, c).expect(200)).body as CampaignView;
    expect(errorCode(await decide(manager, pending.approvalId ?? ''))).toBe(
      'SEPARATE_APPROVER_REQUIRED',
    );
    await decide(owner, pending.approvalId ?? '').expect(201);
    expect((await getCampaign(c.id)).status).toBe('active');
    await setControls({ requireSeparateApprover: false });
  });

  it('rejects stale approvals when the campaign changed', async () => {
    const c = await createCampaign(marketer, { name: 'Stale', totalBudget: 100 });
    const pending = (await submit(marketer, c).expect(200)).body as CampaignView;
    await post(marketer, `${base()}/campaigns/${c.id}/withdraw`).expect(200);
    expect(errorCode(await decide(owner, pending.approvalId ?? ''))).toBe('APPROVAL_NOT_PENDING');
    expect((await getCampaign(c.id)).status).toBe('draft');
  });

  it('schedules start and end, run by the job worker', async () => {
    const start = new Date(Date.now() + hour).toISOString();
    const end = new Date(Date.now() + 2 * hour).toISOString();
    const c = await createCampaign(marketer, {
      name: 'Scheduled',
      totalBudget: 100,
      startAt: start,
      endAt: end,
    });
    const pending = (await submit(marketer, c).expect(200)).body as CampaignView;
    const ok = (await decide(owner, pending.approvalId ?? '').expect(201)).body as {
      outcome: { output: { status: string } };
    };
    expect(ok.outcome.output.status).toBe('scheduled');
    await scheduler.runDue(); // other tests' jobs may be due; this campaign's are not
    expect((await getCampaign(c.id)).status).toBe('scheduled');
    await pool.query(
      `update scheduled_jobs set run_at = now() - interval '1 second' where target_id = $1 and kind = 'campaign_start'`,
      [c.id],
    );
    expect(await scheduler.runDue()).toBeGreaterThanOrEqual(1);
    expect((await getCampaign(c.id)).status).toBe('active');
    await pool.query(
      `update scheduled_jobs set run_at = now() - interval '1 second' where target_id = $1`,
      [c.id],
    );
    await scheduler.runDue();
    expect((await getCampaign(c.id)).status).toBe('completed');
    const left = await pool.query(`select 1 from scheduled_jobs where target_id = $1`, [c.id]);
    expect(left.rowCount).toBe(0);
  });

  it('emergency stop halts spend everywhere and blocks every spend path', async () => {
    const running = await createCampaign(marketer, { name: 'Running', totalBudget: 100 });
    const p1 = (await submit(marketer, running).expect(200)).body as CampaignView;
    await decide(owner, p1.approvalId ?? '').expect(201);
    const waiting = await createCampaign(marketer, { name: 'Waiting', totalBudget: 100 });
    const p2 = (await submit(marketer, waiting).expect(200)).body as CampaignView;
    // A platform budget change queued before the stop.
    const budgetReq = (
      await post(manager, `${base()}/integrations/connections/${connectionId}/actions`, {
        action: 'set_daily_budget',
        campaignId: 'cmp-x',
        dailyBudget: 20,
      }).expect(202)
    ).body as { approvalId: string };

    expect(
      errorCode(
        await post(creative, `${base()}/spend-controls/emergency-stop`, { reason: 'Panic' }),
      ),
    ).toBe('FORBIDDEN');
    const stopped = (
      await post(marketer, `${base()}/spend-controls/emergency-stop`, {
        reason: 'Suspicious spend',
      }).expect(200)
    ).body as SpendControlsView;
    expect(stopped.emergencyStop).toBe(true);
    expect((await getCampaign(running.id)).status).toBe('paused');
    expect((await getCampaign(waiting.id)).status).toBe('draft');
    expect(errorCode(await decide(owner, p2.approvalId ?? ''))).toBe('APPROVAL_NOT_PENDING');

    const again = await getCampaign(running.id);
    expect(errorCode(await submit(marketer, again))).toBe('EMERGENCY_STOP_ACTIVE');
    const budget = (await decide(owner, budgetReq.approvalId).expect(201)).body as {
      status: string;
    };
    expect(budget.status).toBe('failed');

    // Clearing needs spend authority and resumes nothing by itself.
    expect(errorCode(await post(marketer, `${base()}/spend-controls/emergency-stop/clear`))).toBe(
      'FORBIDDEN',
    );
    await post(owner, `${base()}/spend-controls/emergency-stop/clear`).expect(200);
    expect((await getCampaign(running.id)).status).toBe('paused');
    const audit = await pool.query<{ action: string }>(
      `select action from audit_events where company_id = $1 and action like 'spend.emergency%'`,
      [A.id],
    );
    expect(audit.rows.map((r) => r.action).sort()).toEqual([
      'spend.emergency_stop',
      'spend.emergency_stop_cleared',
    ]);
  });
});
