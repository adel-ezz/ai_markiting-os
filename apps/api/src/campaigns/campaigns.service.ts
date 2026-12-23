import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  ErrorCode,
  Permission,
  toMicros,
  type CampaignCreate,
  type CampaignStatus,
  type CampaignUpdate,
  type CampaignView,
} from '@amos/shared';
import { AppException } from '../common/errors/app.exception.js';
import type { RequestMeta } from '../common/http/request-meta.js';
import { JobsService, type Job } from '../jobs/jobs.service.js';
import { AuditService } from '../audit/audit.service.js';
import { ApprovalsService } from '../approvals/approvals.service.js';
import { Db, type Tx } from '../database/db.service.js';
import { approvals, campaigns } from '../database/schema/index.js';
import { IntegrationsService } from '../integrations/integrations.service.js';
import { ResourcesService } from '../resources/resources.service.js';
import { ToolRegistry } from '../ai/tools/tool-registry.js';
import type { ToolContext } from '../ai/tools/tool.types.js';
import { SpendControlsService } from './spend-controls.service.js';

type Row = typeof campaigns.$inferSelect;
export interface CampaignActor {
  companyId: string;
  userId: string;
  permissions: readonly Permission[];
  meta: RequestMeta;
}

const SYSTEM_META: RequestMeta = { ip: null, userAgent: 'amos-scheduler', requestId: 'scheduler' };
const EDITABLE: readonly CampaignStatus[] = ['draft', 'paused'];

const view = (r: Row, mode: 'mock' | 'live'): CampaignView => ({
  id: r.id,
  name: r.name,
  objective: r.objective as CampaignView['objective'],
  platform: r.platform,
  connectionId: r.connectionId,
  mode,
  planId: r.planId,
  creativeIds: r.creativeIds,
  currency: r.currency,
  dailyBudgetMicros: r.dailyBudgetMicros,
  totalBudgetMicros: r.totalBudgetMicros,
  startAt: r.startAt?.toISOString() ?? null,
  endAt: r.endAt?.toISOString() ?? null,
  status: r.status,
  approvalId: r.approvalId,
  externalCampaignId: r.externalCampaignId,
  lastError: r.lastError,
  version: r.version,
  createdAt: r.createdAt.toISOString(),
  updatedAt: r.updatedAt.toISOString(),
});

/**
 * Campaign lifecycle (ADR-0018): draft → pending_approval → scheduled/active ⇄ paused → completed.
 * Every transition that can spend money (launch, resume, budget increase) goes through a recorded
 * approval and the financial controls; pausing and ending only reduce spend and are direct.
 */
@Injectable()
export class CampaignsService implements OnModuleInit {
  private readonly log = new Logger('Campaigns');

  constructor(
    private readonly db: Db,
    private readonly audit: AuditService,
    private readonly approvals: ApprovalsService,
    private readonly integrations: IntegrationsService,
    private readonly resources: ResourcesService,
    private readonly tools: ToolRegistry,
    private readonly spend: SpendControlsService,
    private readonly jobs: JobsService,
  ) {}

  onModuleInit(): void {
    this.integrations.setSpendGuard(this.spend);
    this.spend.onEmergencyStop((actor) => this.haltAll(actor));
    this.tools.register({
      name: 'campaign_launch',
      description:
        'Launch or resume a submitted campaign (starts spend). Runs only from an approved request.',
      input: z.strictObject({ campaignId: z.uuid(), version: z.number().int().positive() }),
      permission: Permission.SPEND_APPROVE,
      risk: 'sensitive',
      run: (ctx, i) => this.executeLaunch(ctx, i as { campaignId: string; version: number }),
    });
    this.jobs.register('campaign_start', (job) => this.handleJob(job));
    this.jobs.register('campaign_end', (job) => this.handleJob(job));
  }

  private async mode(actor: { companyId: string; userId: string }, r: Row) {
    try {
      return (await this.integrations.connectionInfo(actor, r.connectionId)).mode;
    } catch {
      return 'mock' as const;
    }
  }

  private async find(tx: Tx, companyId: string, id: string): Promise<Row> {
    const [row] = await tx
      .select()
      .from(campaigns)
      .where(and(eq(campaigns.id, id), eq(campaigns.companyId, companyId)))
      .limit(1);
    if (!row) throw new AppException(ErrorCode.NOT_FOUND, 'Campaign not found.');
    return row;
  }

  /** Approvals that were rejected, expired or failed send their campaign back to draft. */
  private async reconcile(actor: { companyId: string; userId: string }) {
    await this.db.tx(actor, (tx) =>
      tx
        .update(campaigns)
        .set({ status: 'draft', approvalId: null, updatedAt: sql`now()` })
        .where(
          and(
            eq(campaigns.companyId, actor.companyId),
            eq(campaigns.status, 'pending_approval'),
            sql`exists (select 1 from ${approvals} a where a.id = ${campaigns.approvalId}
              and (a.status in ('rejected','expired','failed') or (a.status = 'pending' and a.expires_at <= now())))`,
          ),
        ),
    );
  }

  async list(actor: { companyId: string; userId: string }): Promise<CampaignView[]> {
    await this.reconcile(actor);
    const rows = await this.db.tx(actor, (tx) =>
      tx
        .select()
        .from(campaigns)
        .where(eq(campaigns.companyId, actor.companyId))
        .orderBy(desc(campaigns.createdAt))
        .limit(500),
    );
    const modes = new Map<string, 'mock' | 'live'>();
    for (const r of rows)
      if (!modes.has(r.connectionId)) modes.set(r.connectionId, await this.mode(actor, r));
    return rows.map((r) => view(r, modes.get(r.connectionId) ?? 'mock'));
  }

  async get(actor: { companyId: string; userId: string }, id: string): Promise<CampaignView> {
    await this.reconcile(actor);
    const row = await this.db.tx(actor, (tx) => this.find(tx, actor.companyId, id));
    return view(row, await this.mode(actor, row));
  }

  /** Creatives must exist; launch additionally requires each to be approved (QC-gated). */
  private async checkRefs(actor: CampaignActor, input: CampaignCreate, requireApproved: boolean) {
    const reader = { ...actor, permissions: [Permission.COMPANY_READ] };
    for (const id of input.creativeIds) {
      const c = await this.resources.get(reader, 'creative', id);
      if (requireApproved && c.status !== 'approved')
        throw new AppException(
          ErrorCode.CREATIVE_NOT_APPROVED,
          `Creative "${c.name}" is not approved. Only approved creatives can run.`,
        );
    }
    if (input.planId) await this.resources.get(reader, 'campaign_plan', input.planId);
  }

  private fields(input: CampaignCreate, currency: string, platform: Row['platform']) {
    return {
      name: input.name,
      objective: input.objective,
      platform,
      connectionId: input.connectionId,
      planId: input.planId,
      creativeIds: [...new Set(input.creativeIds)],
      currency,
      dailyBudgetMicros: toMicros(input.dailyBudget),
      totalBudgetMicros: toMicros(input.totalBudget),
      startAt: input.startAt ? new Date(input.startAt) : null,
      endAt: input.endAt ? new Date(input.endAt) : null,
    };
  }

  async create(actor: CampaignActor, input: CampaignCreate): Promise<CampaignView> {
    const conn = await this.integrations.connectionInfo(actor, input.connectionId);
    await this.checkRefs(actor, input, false);
    const row = await this.db.tx(actor, async (tx) => {
      const [r] = await tx
        .insert(campaigns)
        .values({
          companyId: actor.companyId,
          createdBy: actor.userId,
          ...this.fields(input, conn.currency, conn.platform),
        })
        .returning();
      if (!r) throw new Error('insert returned no row');
      await this.record(tx, actor, 'campaign.create', r, { status: 'draft' });
      return r;
    });
    return view(row, conn.mode);
  }

  async update(actor: CampaignActor, id: string, input: CampaignUpdate): Promise<CampaignView> {
    const conn = await this.integrations.connectionInfo(actor, input.connectionId);
    await this.checkRefs(actor, input, false);
    const row = await this.db.tx(actor, async (tx) => {
      const cur = await this.find(tx, actor.companyId, id);
      if (!EDITABLE.includes(cur.status))
        throw new AppException(
          ErrorCode.INVALID_STATUS_TRANSITION,
          'Only draft or paused campaigns can be edited.',
        );
      if (cur.externalCampaignId && cur.connectionId !== input.connectionId)
        throw new AppException(
          ErrorCode.VALIDATION_FAILED,
          'A launched campaign cannot move to another ad account.',
        );
      const [r] = await tx
        .update(campaigns)
        .set({
          ...this.fields(input, conn.currency, conn.platform),
          version: sql`${campaigns.version} + 1`,
          updatedAt: sql`now()`,
        })
        .where(and(eq(campaigns.id, id), eq(campaigns.version, input.version)))
        .returning();
      if (!r) throw new AppException(ErrorCode.VERSION_CONFLICT, 'Campaign changed; reload.');
      await this.record(tx, actor, 'campaign.update', r, {});
      return r;
    });
    return view(row, conn.mode);
  }

  /** Requests approval to launch (draft) or resume (paused). Checks limits now and again later. */
  async submit(actor: CampaignActor, id: string, version: number): Promise<CampaignView> {
    const cur = await this.db.tx(actor, (tx) => this.find(tx, actor.companyId, id));
    if (cur.version !== version)
      throw new AppException(ErrorCode.VERSION_CONFLICT, 'Campaign changed; reload.');
    if (cur.status !== 'draft' && cur.status !== 'paused')
      throw new AppException(
        ErrorCode.INVALID_STATUS_TRANSITION,
        'Only draft or paused campaigns can be submitted.',
      );
    if (cur.endAt && cur.endAt.getTime() <= Date.now())
      throw new AppException(ErrorCode.VALIDATION_FAILED, 'The end date has passed.');
    await this.integrations.connectionInfo(actor, cur.connectionId);
    await this.checkRefs(actor, this.asInput(cur), true);
    const from = cur.status;
    await this.spend.guarded(actor, this.commitCheck(cur), async (tx) => {
      const [r] = await tx
        .update(campaigns)
        .set({ status: 'pending_approval', submittedBy: actor.userId, updatedAt: sql`now()` })
        .where(
          and(eq(campaigns.id, id), eq(campaigns.version, version), eq(campaigns.status, from)),
        )
        .returning();
      if (!r) throw new AppException(ErrorCode.VERSION_CONFLICT, 'Campaign changed; reload.');
    });
    try {
      const amount = `${(cur.dailyBudgetMicros / 1e6).toFixed(2)}/day, ${(cur.totalBudgetMicros / 1e6).toFixed(2)} total ${cur.currency}`;
      const approvalId = await this.approvals.request(
        { companyId: actor.companyId, userId: actor.userId, meta: actor.meta },
        {
          actionType: 'campaign_launch',
          payload: { campaignId: id, version },
          reason: `${from === 'paused' ? 'Resume' : 'Launch'} campaign "${cur.name}" (${cur.platform}): ${amount}`,
          requireSeparateApprover: await this.spend.requireSeparateApprover(
            actor.companyId,
            actor.userId,
          ),
        },
      );
      const row = await this.db.tx(actor, async (tx) => {
        const [r] = await tx
          .update(campaigns)
          .set({ approvalId })
          .where(eq(campaigns.id, id))
          .returning();
        if (!r) throw new Error('campaign vanished');
        await this.record(tx, actor, 'campaign.submit', r, { approvalId });
        return r;
      });
      return view(row, await this.mode(actor, row));
    } catch (err) {
      await this.db.tx(actor, (tx) =>
        tx.update(campaigns).set({ status: from }).where(eq(campaigns.id, id)),
      );
      throw err;
    }
  }

  private asInput(r: Row): CampaignCreate {
    return {
      name: r.name,
      objective: r.objective as CampaignCreate['objective'],
      connectionId: r.connectionId,
      planId: r.planId,
      creativeIds: r.creativeIds,
      dailyBudget: r.dailyBudgetMicros / 1e6,
      totalBudget: r.totalBudgetMicros / 1e6,
      startAt: r.startAt?.toISOString() ?? null,
      endAt: r.endAt?.toISOString() ?? null,
    };
  }

  private commitCheck(r: Row) {
    return {
      kind: 'commit' as const,
      campaignId: r.id,
      dailyMicros: r.dailyBudgetMicros,
      totalMicros: r.totalBudgetMicros,
      currency: r.currency,
    };
  }

  /** The `campaign_launch` tool body: runs only for an approved request. */
  private async executeLaunch(ctx: ToolContext, i: { campaignId: string; version: number }) {
    if (ctx.source !== 'approval')
      throw new AppException(ErrorCode.APPROVAL_REQUIRED, 'Launching requires an approval.');
    const actor: CampaignActor = {
      companyId: ctx.companyId,
      userId: ctx.userId,
      permissions: ctx.permissions,
      meta: ctx.meta,
    };
    const cur = await this.db.tx(actor, (tx) => this.find(tx, actor.companyId, i.campaignId));
    if (cur.status !== 'pending_approval' || cur.version !== i.version)
      throw new AppException(
        ErrorCode.CONFLICT,
        'The campaign changed after this approval was requested. Submit it again.',
      );
    // Everything is re-validated at execution time: creatives, connection, limits, stop.
    await this.checkRefs(actor, this.asInput(cur), true);
    await this.integrations.connectionInfo(actor, cur.connectionId);
    const future = cur.startAt !== null && cur.startAt.getTime() > Date.now();
    if (future) {
      await this.spend.guarded(actor, this.commitCheck(cur), async (tx) => {
        await this.setStatus(tx, cur, 'scheduled', {});
        await this.enqueue(tx, cur, 'campaign_start', cur.startAt ?? new Date());
        if (cur.endAt) await this.enqueue(tx, cur, 'campaign_end', cur.endAt);
        await this.record(tx, actor, 'campaign.scheduled', cur, { startAt: cur.startAt });
      });
      return { status: 'scheduled', campaignId: cur.id };
    }
    await this.spend.guarded(actor, this.commitCheck(cur), () => Promise.resolve());
    return this.launch(actor, cur);
  }

  /**
   * Creates the platform campaign paused (if needed), then activates it while holding the spend
   * lock, so an emergency stop either happens before (refused) or after (pauses it).
   */
  private async launch(actor: CampaignActor, cur: Row) {
    let externalId = cur.externalCampaignId;
    try {
      if (!externalId) {
        externalId = await this.integrations.createExternalCampaign(actor, cur.connectionId, {
          name: cur.name,
          objective: cur.objective,
          dailyBudgetMicros: cur.dailyBudgetMicros,
        });
        const ext = externalId;
        await this.db.tx(actor, (tx) =>
          tx.update(campaigns).set({ externalCampaignId: ext }).where(eq(campaigns.id, cur.id)),
        );
      }
      const ext = externalId;
      await this.spend.guarded(actor, { kind: 'resume' }, async (tx) => {
        await this.integrations.setExternalStatus(actor, cur.connectionId, ext, 'active');
        await this.setStatus(tx, cur, 'active', { lastError: '' });
        if (cur.endAt) await this.enqueue(tx, cur, 'campaign_end', cur.endAt);
        await this.record(tx, actor, 'campaign.launch', cur, { externalCampaignId: ext });
      });
      return { status: 'active', campaignId: cur.id, externalCampaignId: ext };
    } catch (err) {
      const message = err instanceof AppException ? err.message : 'The platform call failed.';
      await this.db.tx(actor, async (tx) => {
        await this.setStatus(tx, cur, 'paused', { lastError: message });
        await this.record(tx, actor, 'campaign.launch_failed', cur, { error: message });
      });
      throw err;
    }
  }

  private async setStatus(tx: Tx, cur: Row, status: CampaignStatus, extra: Partial<Row>) {
    await tx
      .update(campaigns)
      .set({ ...extra, status, updatedAt: sql`now()` })
      .where(eq(campaigns.id, cur.id));
  }

  private enqueue(tx: Tx, cur: Row, kind: string, runAt: Date) {
    return this.jobs.enqueue(tx, { companyId: cur.companyId, kind, targetId: cur.id, runAt });
  }

  private dropJobs(tx: Tx, cur: Row, kinds: string[]) {
    return this.jobs.cancel(tx, cur.id, kinds);
  }

  /** Pause or end: only reduces spend, so it is direct (audited), never blocked by limits. */
  /** Internal campaign (if any) behind an ad-platform campaign id, for spend-reducing automation. */
  async findByExternal(
    actor: { companyId: string; userId: string },
    connectionId: string,
    externalId: string,
  ): Promise<{ id: string; status: string } | null> {
    const [row] = await this.db.tx(actor, (tx) =>
      tx
        .select({ id: campaigns.id, status: campaigns.status })
        .from(campaigns)
        .where(
          and(
            eq(campaigns.companyId, actor.companyId),
            eq(campaigns.connectionId, connectionId),
            eq(campaigns.externalCampaignId, externalId),
          ),
        )
        .limit(1),
    );
    return row ?? null;
  }

  async stop(
    actor: CampaignActor,
    id: string,
    to: 'paused' | 'completed',
    reason = 'manual',
  ): Promise<CampaignView> {
    const cur = await this.db.tx(actor, (tx) => this.find(tx, actor.companyId, id));
    const allowed: CampaignStatus[] =
      to === 'paused' ? ['active', 'scheduled'] : ['active', 'paused', 'scheduled'];
    if (!allowed.includes(cur.status))
      throw new AppException(
        ErrorCode.INVALID_STATUS_TRANSITION,
        `A ${cur.status} campaign cannot be ${to === 'paused' ? 'paused' : 'ended'}.`,
      );
    let lastError = '';
    if (cur.externalCampaignId && cur.status === 'active') {
      try {
        await this.integrations.setExternalStatus(
          actor,
          cur.connectionId,
          cur.externalCampaignId,
          'paused',
        );
      } catch (err) {
        // Recorded loudly: the platform may still be spending.
        lastError = `Platform pause failed: ${err instanceof AppException ? err.message : 'error'}`;
      }
    }
    const row = await this.db.tx(actor, async (tx) => {
      await this.setStatus(tx, cur, to, { lastError });
      await this.dropJobs(
        tx,
        cur,
        to === 'paused' ? ['campaign_start'] : ['campaign_start', 'campaign_end'],
      );
      await this.record(tx, actor, to === 'paused' ? 'campaign.pause' : 'campaign.end', cur, {
        reason,
        ...(lastError ? { error: lastError } : {}),
      });
      return this.find(tx, actor.companyId, id);
    });
    if (lastError) throw new AppException(ErrorCode.INTEGRATION_FAILED, lastError);
    return view(row, await this.mode(actor, row));
  }

  /** Withdraw a pending request (back to draft) or archive a draft/completed campaign. */
  async withdraw(actor: CampaignActor, id: string): Promise<CampaignView> {
    const cur = await this.db.tx(actor, (tx) => this.find(tx, actor.companyId, id));
    if (cur.status !== 'pending_approval')
      throw new AppException(ErrorCode.INVALID_STATUS_TRANSITION, 'Nothing to withdraw.');
    if (cur.approvalId)
      await this.approvals
        .claim(actor, cur.approvalId, 'rejected', 'Withdrawn by requester')
        .catch(() => undefined);
    const row = await this.db.tx(actor, async (tx) => {
      await this.setStatus(tx, cur, cur.externalCampaignId ? 'paused' : 'draft', {
        approvalId: null,
      });
      await this.record(tx, actor, 'campaign.withdraw', cur, {});
      return this.find(tx, actor.companyId, id);
    });
    return view(row, await this.mode(actor, row));
  }

  async archive(actor: CampaignActor, id: string): Promise<CampaignView> {
    const row = await this.db.tx(actor, async (tx) => {
      const cur = await this.find(tx, actor.companyId, id);
      if (cur.status !== 'draft' && cur.status !== 'completed')
        throw new AppException(
          ErrorCode.INVALID_STATUS_TRANSITION,
          'Only draft or completed campaigns can be archived.',
        );
      await this.setStatus(tx, cur, 'archived', {});
      await this.record(tx, actor, 'campaign.archive', cur, {});
      return this.find(tx, actor.companyId, id);
    });
    return view(row, await this.mode(actor, row));
  }

  /** Emergency stop: pause everything running or scheduled; send pending requests back. */
  private async haltAll(a: { companyId: string; userId: string; meta: RequestMeta }) {
    const actor: CampaignActor = { ...a, permissions: [Permission.COMPANY_READ] };
    const rows = await this.db.tx(actor, (tx) =>
      tx
        .select()
        .from(campaigns)
        .where(
          and(
            eq(campaigns.companyId, actor.companyId),
            inArray(campaigns.status, ['active', 'scheduled', 'pending_approval']),
          ),
        ),
    );
    for (const r of rows) {
      try {
        if (r.status === 'pending_approval') await this.withdraw(actor, r.id);
        else await this.stop(actor, r.id, 'paused', 'emergency_stop');
      } catch (err) {
        this.log.error(`Emergency stop could not pause campaign ${r.id}: ${String(err)}`);
      }
    }
  }

  /** Job handler: start a scheduled campaign or end a running one (idempotent). */
  private async handleJob(job: Job) {
    const actor: CampaignActor = {
      companyId: job.companyId,
      userId: '',
      permissions: [Permission.COMPANY_READ],
      meta: SYSTEM_META,
    };
    const cur = await this.db.tx(actor, (tx) => this.find(tx, job.companyId, job.targetId));
    if (job.kind === 'campaign_end') {
      if (['active', 'paused', 'scheduled'].includes(cur.status))
        await this.stop(actor, cur.id, 'completed', 'end_date');
      return;
    }
    if (cur.status !== 'scheduled') return;
    try {
      await this.checkRefs(actor, this.asInput(cur), true);
      await this.launch(actor, cur);
    } catch (err) {
      await this.db.tx(actor, async (tx) => {
        const now = await this.find(tx, job.companyId, job.targetId);
        if (now.status === 'scheduled')
          await this.setStatus(tx, now, 'paused', {
            lastError: err instanceof AppException ? err.message : 'Scheduled start failed.',
          });
      });
      throw err;
    }
  }

  private async record(
    tx: Tx,
    actor: { companyId: string; userId: string; meta: RequestMeta },
    action: string,
    r: Row,
    metadata: Record<string, unknown>,
  ) {
    await this.audit.record(
      tx,
      {
        action,
        companyId: actor.companyId,
        actorUserId: actor.userId || null,
        targetType: 'campaign',
        targetId: r.id,
        metadata: {
          platform: r.platform,
          dailyBudgetMicros: r.dailyBudgetMicros,
          totalBudgetMicros: r.totalBudgetMicros,
          ...(actor.userId ? {} : { system: 'scheduler' }),
          ...metadata,
        },
      },
      actor.meta,
    );
  }
}
