import { NotificationsService } from '../notifications/notifications.service.js';
import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { and, desc, eq, gte, inArray, sql } from 'drizzle-orm';
import {
  analyzeExperiment,
  computeKpis,
  DEFAULT_OPTIMIZATION_SETTINGS,
  ErrorCode,
  evaluatePlaybook,
  mayAutoApply,
  Permission,
  playbookRuleSchema,
  previousPeriod,
  STARTER_PLAYBOOK,
  type CampaignSnapshot,
  type ExperimentCreate,
  type ExperimentMetric,
  type ExperimentView,
  type OptimizationSettingsInput,
  type OptimizationSettingsView,
  type PlaybookRuleInput,
  type PlaybookRuleView,
  type RecommendationAccept,
  type RecommendationEvidence,
  type RecommendationFeedback,
  type RecommendationView,
  explainRuleAction,
  type RulePerformance,
} from '@amos/shared';
import { AppException } from '../common/errors/app.exception.js';
import type { RequestMeta } from '../common/http/request-meta.js';
import { AuditService } from '../audit/audit.service.js';
import { BudgetService } from '../ai/budget.service.js';
import { AnalyticsService } from '../analytics/analytics.service.js';
import { CampaignsService } from '../campaigns/campaigns.service.js';
import { SpendControlsService } from '../campaigns/spend-controls.service.js';
import { Db, type Tx } from '../database/db.service.js';
import {
  experiments,
  optimizationSettings,
  playbookRules,
  recommendations,
} from '../database/schema/index.js';
import { IntegrationsService } from '../integrations/integrations.service.js';
import { MediaBuyingService } from './media-buying.service.js';
import { JobsService, type Job } from '../jobs/jobs.service.js';

export interface OptActor {
  companyId: string;
  userId: string;
  permissions: readonly Permission[];
  meta: RequestMeta;
}
type Reader = { companyId: string; userId: string };
type RuleRow = typeof playbookRules.$inferSelect;
type RecRow = typeof recommendations.$inferSelect;
const SYSTEM_META: RequestMeta = { ip: null, userAgent: 'amos-optimizer', requestId: 'optimizer' };
const DAY_MS = 86_400_000;
const iso = (d: Date) => d.toISOString().slice(0, 10);

/**
 * Decision engine, feedback loop, autonomy policy and experiments (ADR-0021).
 * Every platform change goes through the existing approval workflow, except the single
 * automatic action the autonomy policy allows: a high-confidence PAUSE at autonomy level 3
 * with auto-apply enabled, within a daily cap, never during an emergency stop.
 */
@Injectable()
export class OptimizationService implements OnModuleInit {
  private readonly log = new Logger('Optimization');

  constructor(
    private readonly db: Db,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
    private readonly analytics: AnalyticsService,
    private readonly budget: BudgetService,
    private readonly spend: SpendControlsService,
    private readonly campaigns: CampaignsService,
    private readonly integrations: IntegrationsService,
    private readonly jobs: JobsService,
    private readonly mediaBuying: MediaBuyingService,
  ) {}

  onModuleInit(): void {
    this.jobs.register('optimization_run', async (job) => {
      await this.scheduledRun(job);
    });
  }

  // ---- playbook --------------------------------------------------------------------------------
  private ruleView(r: RuleRow): PlaybookRuleView {
    const rule = playbookRuleSchema.parse({ ...r.rule, enabled: r.enabled });
    return {
      ...rule,
      id: r.id,
      source: r.source,
      version: r.version,
      createdAt: r.createdAt.toISOString(),
      updatedAt: r.updatedAt.toISOString(),
    };
  }

  /** Lists rules; a company without rules is seeded once with the starter playbook. */
  async rules(actor: Reader): Promise<PlaybookRuleView[]> {
    return this.db.tx(actor, async (tx) => {
      let rows = await tx
        .select()
        .from(playbookRules)
        .where(eq(playbookRules.companyId, actor.companyId))
        .orderBy(playbookRules.createdAt);
      if (!rows.length) {
        // Serialise concurrent first reads so the starter set is inserted only once.
        await tx.execute(
          sql`SELECT pg_advisory_xact_lock(hashtext(${`playbook:${actor.companyId}`}))`,
        );
        rows = await tx
          .select()
          .from(playbookRules)
          .where(eq(playbookRules.companyId, actor.companyId));
        if (!rows.length)
          rows = await tx
            .insert(playbookRules)
            .values(
              STARTER_PLAYBOOK.map((r) => ({
                companyId: actor.companyId,
                source: 'starter' as const,
                rule: r,
                enabled: r.enabled,
              })),
            )
            .returning();
      }
      return rows.map((r) => this.ruleView(r));
    });
  }

  private async audited<T>(
    actor: OptActor,
    action: string,
    targetId: string,
    metadata: Record<string, unknown>,
    fn: (tx: Tx) => Promise<T>,
  ): Promise<T> {
    return this.db.tx(actor, async (tx) => {
      const out = await fn(tx);
      await this.audit.record(
        tx,
        {
          action,
          companyId: actor.companyId,
          actorUserId: actor.userId || null,
          targetType: action.split('.')[0] ?? 'optimization',
          targetId,
          metadata,
        },
        actor.meta,
      );
      return out;
    });
  }

  async createRule(actor: OptActor, input: PlaybookRuleInput): Promise<PlaybookRuleView> {
    await this.rules(actor); // seed first so the starter set is not skipped
    const row = await this.audited(
      actor,
      'playbook.create',
      actor.companyId,
      { name: input.name },
      async (tx) => {
        const [r] = await tx
          .insert(playbookRules)
          .values({
            companyId: actor.companyId,
            source: 'custom',
            rule: input,
            enabled: input.enabled,
            createdBy: actor.userId,
          })
          .returning();
        if (!r) throw new Error('insert returned no row');
        return r;
      },
    );
    return this.ruleView(row);
  }

  async updateRule(
    actor: OptActor,
    id: string,
    version: number,
    input: PlaybookRuleInput,
  ): Promise<PlaybookRuleView> {
    const row = await this.audited(
      actor,
      'playbook.update',
      id,
      { name: input.name, enabled: input.enabled },
      async (tx) => {
        const [r] = await tx
          .update(playbookRules)
          .set({
            rule: input,
            enabled: input.enabled,
            version: version + 1,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(playbookRules.id, id),
              eq(playbookRules.companyId, actor.companyId),
              eq(playbookRules.version, version),
            ),
          )
          .returning();
        if (!r)
          throw new AppException(
            ErrorCode.VERSION_CONFLICT,
            'The rule was changed by someone else or no longer exists.',
          );
        return r;
      },
    );
    return this.ruleView(row);
  }

  async deleteRule(actor: OptActor, id: string): Promise<void> {
    await this.audited(actor, 'playbook.delete', id, {}, async (tx) => {
      const gone = await tx
        .delete(playbookRules)
        .where(and(eq(playbookRules.id, id), eq(playbookRules.companyId, actor.companyId)))
        .returning({ id: playbookRules.id });
      if (!gone.length) throw new AppException(ErrorCode.NOT_FOUND, 'Rule not found.');
    });
  }

  /** Imports a playbook (e.g. exported from another company of the same owner). */
  async importRules(actor: OptActor, rules: PlaybookRuleInput[]): Promise<{ imported: number }> {
    await this.rules(actor);
    return this.audited(
      actor,
      'playbook.import',
      actor.companyId,
      { count: rules.length },
      async (tx) => {
        await tx.insert(playbookRules).values(
          rules.map((r) => ({
            companyId: actor.companyId,
            source: 'import' as const,
            rule: r,
            enabled: r.enabled,
            createdBy: actor.userId,
          })),
        );
        return { imported: rules.length };
      },
    );
  }

  // ---- settings --------------------------------------------------------------------------------
  async settings(actor: Reader): Promise<OptimizationSettingsView> {
    const [row] = await this.db.tx(actor, (tx) =>
      tx
        .select()
        .from(optimizationSettings)
        .where(eq(optimizationSettings.companyId, actor.companyId))
        .limit(1),
    );
    const ai = await this.budget.getSettings(actor);
    const base = row
      ? {
          lookbackDays: row.lookbackDays as 7 | 14 | 30,
          autoApplyEnabled: row.autoApplyEnabled,
          maxAutoActionsPerDay: row.maxAutoActionsPerDay,
          version: row.version,
          lastRunAt: row.lastRunAt?.toISOString() ?? null,
        }
      : { ...DEFAULT_OPTIMIZATION_SETTINGS, version: 0, lastRunAt: null };
    return {
      ...base,
      autonomyLevel: ai.autonomyLevel,
      effectiveAutoApply: base.autoApplyEnabled && ai.autonomyLevel >= 3,
    };
  }

  async updateSettings(
    actor: OptActor,
    input: OptimizationSettingsInput,
  ): Promise<OptimizationSettingsView> {
    await this.audited(
      actor,
      'optimization.settings.update',
      actor.companyId,
      {
        lookbackDays: input.lookbackDays,
        autoApplyEnabled: input.autoApplyEnabled,
        maxAutoActionsPerDay: input.maxAutoActionsPerDay,
      },
      async (tx) => {
        const values = {
          lookbackDays: input.lookbackDays,
          autoApplyEnabled: input.autoApplyEnabled,
          maxAutoActionsPerDay: input.maxAutoActionsPerDay,
        };
        const done =
          input.version === 0
            ? await tx
                .insert(optimizationSettings)
                .values({ companyId: actor.companyId, ...values })
                .onConflictDoNothing()
                .returning()
            : await tx
                .update(optimizationSettings)
                .set({ ...values, version: input.version + 1, updatedAt: new Date() })
                .where(
                  and(
                    eq(optimizationSettings.companyId, actor.companyId),
                    eq(optimizationSettings.version, input.version),
                  ),
                )
                .returning();
        if (!done.length)
          throw new AppException(
            ErrorCode.VERSION_CONFLICT,
            'Settings were changed by someone else.',
          );
        await this.jobs.ensure(tx, {
          companyId: actor.companyId,
          kind: 'optimization_run',
          targetId: actor.companyId,
          runAt: new Date(Date.now() + DAY_MS),
        });
      },
    );
    return this.settings(actor);
  }

  // ---- decision engine -------------------------------------------------------------------------
  private async snapshots(actor: Reader, lookbackDays: number) {
    const to = iso(new Date(Date.now() - DAY_MS));
    const from = iso(new Date(Date.now() - lookbackDays * DAY_MS));
    const prev = previousPeriod({ from, to });
    const [cur, before] = await Promise.all([
      this.analytics.campaignTotals(actor, { from, to }),
      this.analytics.campaignTotals(actor, prev),
    ]);
    const prevBy = new Map(before.map((r) => [`${r.connectionId}:${r.campaignId}`, r.totals]));
    const snaps: CampaignSnapshot[] = cur.map((r) => ({
      connectionId: r.connectionId,
      platform: r.platform,
      campaignId: r.campaignId,
      campaignName: r.campaignName,
      objective: r.objective,
      mock: r.mock,
      days: r.days,
      totals: r.totals,
      previous: prevBy.get(`${r.connectionId}:${r.campaignId}`) ?? null,
    }));
    return { snaps, range: { from, to } };
  }

  /**
   * Evaluates the playbook and stores new recommendations. Open recommendations whose condition
   * no longer holds expire. Returns counts; auto-applies only what the autonomy policy allows.
   */
  async run(actor: OptActor): Promise<{ created: number; expired: number; autoApplied: number }> {
    const settings = await this.settings(actor);
    const rules = (await this.rules(actor)).filter((r) => r.enabled);
    const { snaps, range } = await this.snapshots(actor, settings.lookbackDays);
    const drafts = evaluatePlaybook(rules, snaps, range);
    const result = await this.db.tx(actor, async (tx) => {
      // One run at a time per company.
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtext(${`optimize:${actor.companyId}`}))`,
      );
      const open = await tx
        .select()
        .from(recommendations)
        .where(
          and(eq(recommendations.companyId, actor.companyId), eq(recommendations.status, 'open')),
        );
      const key = (r: { ruleId: string; connectionId: string; campaignId: string }) =>
        `${r.ruleId}:${r.connectionId}:${r.campaignId}`;
      const fired = new Set(drafts.map(key));
      const stale = open.filter((o) => !fired.has(key(o))).map((o) => o.id);
      if (stale.length)
        await tx
          .update(recommendations)
          .set({ status: 'expired', decidedAt: new Date(), decidedBy: 'system' })
          .where(inArray(recommendations.id, stale));
      const openKeys = new Set(open.map(key));
      const fresh = drafts.filter((d) => !openKeys.has(key(d)));
      const inserted = fresh.length
        ? await tx
            .insert(recommendations)
            .values(
              fresh.map((d) => ({
                companyId: actor.companyId,
                ruleId: d.ruleId,
                connectionId: d.connectionId,
                platform: d.platform,
                campaignId: d.campaignId,
                campaignName: d.campaignName,
                action: d.action,
                actionPercent: d.actionPercent,
                confidence: d.confidence,
                mock: d.mock,
                evidence: d.evidence as unknown as Record<string, unknown>,
                status: 'open' as const,
              })),
            )
            .onConflictDoNothing()
            .returning()
        : [];
      await tx
        .insert(optimizationSettings)
        .values({ companyId: actor.companyId, lastRunAt: new Date() })
        .onConflictDoUpdate({
          target: optimizationSettings.companyId,
          set: { lastRunAt: new Date() },
        });
      await this.jobs.ensure(tx, {
        companyId: actor.companyId,
        kind: 'optimization_run',
        targetId: actor.companyId,
        runAt: new Date(Date.now() + DAY_MS),
      });
      await this.audit.record(
        tx,
        {
          action: 'optimization.run',
          companyId: actor.companyId,
          actorUserId: actor.userId || null,
          targetType: 'company',
          targetId: actor.companyId,
          metadata: {
            created: inserted.length,
            expired: stale.length,
            rules: rules.length,
            ...range,
          },
        },
        actor.meta,
      );
      return { inserted, expired: stale.length };
    });
    const autoApplied = await this.autoApply(actor, settings, result.inserted);
    return { created: result.inserted.length, expired: result.expired, autoApplied };
  }

  /** The autonomy policy (shared `mayAutoApply`): high-confidence pauses only, capped per day. */
  private async autoApply(
    actor: OptActor,
    settings: OptimizationSettingsView,
    recs: RecRow[],
  ): Promise<number> {
    if (!settings.effectiveAutoApply || settings.maxAutoActionsPerDay === 0) return 0;
    const controls = await this.spend.view(actor);
    let applied = 0;
    for (const r of recs) {
      if (
        !mayAutoApply(
          { action: r.action as 'pause', confidence: r.confidence },
          settings.autonomyLevel,
          settings,
          controls.emergencyStop,
        )
      )
        continue;
      const claimed = await this.db.tx(actor, async (tx) => {
        await tx.execute(
          sql`SELECT pg_advisory_xact_lock(hashtext(${`autoapply:${actor.companyId}`}))`,
        );
        const [{ n } = { n: '0' }] = await tx
          .select({ n: sql<string>`count(*)` })
          .from(recommendations)
          .where(
            and(
              eq(recommendations.companyId, actor.companyId),
              eq(recommendations.decidedBy, 'auto'),
              gte(recommendations.decidedAt, new Date(Date.now() - DAY_MS)),
            ),
          );
        if (Number(n) >= settings.maxAutoActionsPerDay) return false;
        const upd = await tx
          .update(recommendations)
          .set({ status: 'applied', decidedBy: 'auto', decidedAt: new Date() })
          .where(and(eq(recommendations.id, r.id), eq(recommendations.status, 'open')))
          .returning({ id: recommendations.id });
        return upd.length === 1;
      });
      if (!claimed) continue;
      try {
        const internal = await this.campaigns.findByExternal(actor, r.connectionId, r.campaignId);
        if (internal && ['active', 'scheduled'].includes(internal.status))
          await this.campaigns.stop(
            { ...actor, permissions: [Permission.CAMPAIGNS_MANAGE] },
            internal.id,
            'paused',
            'optimizer',
          );
        else
          await this.integrations.setExternalStatus(actor, r.connectionId, r.campaignId, 'paused');
        applied++;
        await this.db.tx(actor, (tx) =>
          this.audit
            .record(
              tx,
              {
                action: 'optimization.auto_apply',
                companyId: actor.companyId,
                actorUserId: null,
                targetType: 'recommendation',
                targetId: r.id,
                metadata: {
                  action: 'pause',
                  ruleId: r.ruleId,
                  campaignId: r.campaignId,
                  evidence: r.evidence,
                },
              },
              SYSTEM_META,
            )
            .then(() =>
              this.notifications.toPermission(tx, actor.companyId, Permission.SPEND_APPROVE, {
                kind: 'auto_action',
                params: { action: 'pause', campaignId: r.campaignId },
                link: 'optimization',
              }),
            ),
        );
      } catch (e) {
        this.log.warn(`Auto-pause failed for recommendation ${r.id}: ${String(e)}`);
        await this.db.tx(actor, (tx) =>
          tx
            .update(recommendations)
            .set({
              status: 'open',
              decidedBy: null,
              decidedAt: null,
              feedbackNote: 'Automatic pause failed; review manually.',
            })
            .where(eq(recommendations.id, r.id)),
        );
      }
    }
    return applied;
  }

  private async scheduledRun(job: Job): Promise<void> {
    const actor: OptActor = {
      companyId: job.companyId,
      userId: '',
      permissions: [],
      meta: SYSTEM_META,
    };
    await this.run(actor);
    // Continuous monitoring: alerts only, never changes; a failure must not block the optimizer.
    await this.mediaBuying.monitor(actor).catch((e: unknown) => {
      this.log.warn(`Media-buying monitor failed for ${job.companyId}: ${String(e)}`);
    });
  }

  // ---- recommendations -------------------------------------------------------------------------
  private async recView(rows: RecRow[], actor: Reader): Promise<RecommendationView[]> {
    const rules = new Map((await this.rules(actor)).map((r) => [r.id, r]));
    return rows.map((r) => {
      const rule = rules.get(r.ruleId);
      return {
        id: r.id,
        ruleId: r.ruleId,
        ruleName: rule?.name ?? '',
        rationale: rule?.rationale ?? '',
        connectionId: r.connectionId,
        platform: r.platform,
        campaignId: r.campaignId,
        campaignName: r.campaignName,
        action: r.action as RecommendationView['action'],
        actionPercent: r.actionPercent,
        confidence: r.confidence,
        mock: r.mock,
        evidence: r.evidence as unknown as RecommendationEvidence,
        status: r.status,
        decidedBy: r.decidedBy,
        decidedAt: r.decidedAt?.toISOString() ?? null,
        approvalId: r.approvalId,
        useful: r.useful,
        feedbackNote: r.feedbackNote,
        createdAt: r.createdAt.toISOString(),
        explanation: explainRuleAction({
          action: r.action as RecommendationView['action'],
          actionPercent: r.actionPercent,
          spend: (r.evidence as unknown as RecommendationEvidence).spend,
          currency: null,
          confidence: r.confidence,
          mock: r.mock,
        }),
      };
    });
  }

  async list(actor: Reader, status?: RecRow['status']): Promise<RecommendationView[]> {
    const rows = await this.db.tx(actor, (tx) =>
      tx
        .select()
        .from(recommendations)
        .where(
          and(
            eq(recommendations.companyId, actor.companyId),
            status ? eq(recommendations.status, status) : undefined,
          ),
        )
        .orderBy(desc(recommendations.createdAt))
        .limit(300),
    );
    return this.recView(rows, actor);
  }

  /** Claims an open recommendation atomically (a second decision gets APPROVAL_NOT_PENDING-style 409). */
  private async claim(
    tx: Tx,
    actor: OptActor,
    id: string,
    to: 'accepted' | 'dismissed',
    note: string,
  ) {
    const [r] = await tx
      .update(recommendations)
      .set({ status: to, decidedBy: actor.userId, decidedAt: new Date(), feedbackNote: note })
      .where(
        and(
          eq(recommendations.id, id),
          eq(recommendations.companyId, actor.companyId),
          eq(recommendations.status, 'open'),
        ),
      )
      .returning();
    if (!r) throw new AppException(ErrorCode.CONFLICT, 'This recommendation is no longer open.');
    return r;
  }

  /**
   * Accepting a platform action creates an approval request through the same tool path users use
   * (re-validated at execution, spend-guarded). Creative refresh and review are manual tasks.
   */
  async accept(
    actor: OptActor,
    id: string,
    input: RecommendationAccept,
  ): Promise<RecommendationView> {
    const rec = await this.db.tx(actor, (tx) =>
      this.claim(tx, actor, id, 'accepted', input.note ?? ''),
    );
    try {
      let approvalId: string | null = null;
      if (rec.action === 'pause') {
        approvalId = (
          await this.integrations.requestAction(actor, rec.connectionId, {
            action: 'set_status',
            campaignId: rec.campaignId,
            status: 'paused',
          })
        ).approvalId;
      } else if (rec.action === 'increase_budget' || rec.action === 'decrease_budget') {
        if (input.dailyBudget === undefined)
          throw new AppException(
            ErrorCode.VALIDATION_FAILED,
            'A new daily budget is required for budget changes.',
          );
        approvalId = (
          await this.integrations.requestAction(actor, rec.connectionId, {
            action: 'set_daily_budget',
            campaignId: rec.campaignId,
            dailyBudget: input.dailyBudget,
          })
        ).approvalId;
      }
      const row = await this.audited(
        actor,
        'recommendation.accept',
        id,
        { action: rec.action, approvalId },
        async (tx) => {
          const [r] = await tx
            .update(recommendations)
            .set({ approvalId })
            .where(eq(recommendations.id, id))
            .returning();
          if (!r) throw new Error('update returned no row');
          return r;
        },
      );
      return (await this.recView([row], actor))[0] as RecommendationView;
    } catch (e) {
      // Re-open so the decision can be retried; nothing was requested.
      await this.db.tx(actor, (tx) =>
        tx
          .update(recommendations)
          .set({ status: 'open', decidedBy: null, decidedAt: null })
          .where(eq(recommendations.id, id)),
      );
      throw e;
    }
  }

  async dismiss(actor: OptActor, id: string, note: string): Promise<void> {
    await this.audited(actor, 'recommendation.dismiss', id, {}, (tx) =>
      this.claim(tx, actor, id, 'dismissed', note),
    );
  }

  /** Feedback on any decided recommendation feeds the rule's performance (the learning loop). */
  async feedback(actor: OptActor, id: string, input: RecommendationFeedback): Promise<void> {
    await this.audited(
      actor,
      'recommendation.feedback',
      id,
      { useful: input.useful },
      async (tx) => {
        const upd = await tx
          .update(recommendations)
          .set({ useful: input.useful, ...(input.note ? { feedbackNote: input.note } : {}) })
          .where(and(eq(recommendations.id, id), eq(recommendations.companyId, actor.companyId)))
          .returning({ id: recommendations.id });
        if (!upd.length) throw new AppException(ErrorCode.NOT_FOUND, 'Recommendation not found.');
      },
    );
  }

  /**
   * Rule performance: how often each rule fired, how people decided, their feedback and the
   * observed change of the rule's KPI in the lookback window after accepted/applied decisions.
   */
  async performance(actor: Reader): Promise<RulePerformance[]> {
    const settings = await this.settings(actor);
    const rules = await this.rules(actor);
    const rows = await this.db.tx(actor, (tx) =>
      tx.select().from(recommendations).where(eq(recommendations.companyId, actor.companyId)),
    );
    const out: RulePerformance[] = [];
    for (const rule of rules) {
      const mine = rows.filter((r) => r.ruleId === rule.id);
      const changes: number[] = [];
      for (const r of mine) {
        if (!['accepted', 'applied'].includes(r.status) || !r.decidedAt) continue;
        const start = r.decidedAt;
        const end = new Date(start.getTime() + settings.lookbackDays * DAY_MS);
        if (end.getTime() > Date.now()) continue; // outcome window not complete yet
        const after = (
          await this.analytics.campaignTotals(actor, {
            from: iso(start),
            to: iso(new Date(end.getTime() - DAY_MS)),
          })
        ).find((c) => c.connectionId === r.connectionId && c.campaignId === r.campaignId);
        const ev = r.evidence as unknown as RecommendationEvidence;
        const afterValue = after ? computeKpis(after.totals)[ev.kpi] : null;
        if (afterValue !== null && ev.value !== 0)
          changes.push(((afterValue - ev.value) / Math.abs(ev.value)) * 100);
      }
      out.push({
        ruleId: rule.id,
        name: rule.name,
        fired: mine.length,
        accepted: mine.filter((r) => r.status === 'accepted').length,
        applied: mine.filter((r) => r.status === 'applied').length,
        dismissed: mine.filter((r) => r.status === 'dismissed').length,
        usefulYes: mine.filter((r) => r.useful === true).length,
        usefulNo: mine.filter((r) => r.useful === false).length,
        meanOutcomeChangePct: changes.length
          ? Math.round((changes.reduce((a, b) => a + b, 0) / changes.length) * 100) / 100
          : null,
        outcomes: changes.length,
      });
    }
    return out;
  }

  // ---- experiments -----------------------------------------------------------------------------
  private async analyse(
    actor: Reader,
    e: typeof experiments.$inferSelect,
  ): Promise<ExperimentView> {
    const totals = await this.analytics.campaignTotals(actor, {
      from: e.periodFrom,
      to: e.periodTo,
    });
    const variants = e.variants.map((v) => {
      const row = totals.find(
        (t) => t.connectionId === v.connectionId && t.campaignId === v.campaignId,
      );
      return { label: v.label, totals: row?.totals, mock: row?.mock ?? false };
    });
    const analysis = analyzeExperiment(
      e.metric as ExperimentMetric,
      variants.map((v) => ({
        label: v.label,
        totals: v.totals ?? {
          impressions: 0,
          reach: 0,
          clicks: 0,
          landingPageViews: 0,
          engagements: 0,
          videoViews: 0,
          thruplays: 0,
          leads: 0,
          purchases: 0,
          installs: 0,
          spendMicros: 0,
          revenueMicros: 0,
        },
      })),
    );
    return {
      id: e.id,
      name: e.name,
      hypothesis: e.hypothesis,
      metric: e.metric as ExperimentMetric,
      variants: e.variants,
      from: e.periodFrom,
      to: e.periodTo,
      status: e.status,
      decision: e.decision,
      mock: variants.some((v) => v.mock),
      analysis,
      createdAt: e.createdAt.toISOString(),
    };
  }

  async experiments(actor: Reader): Promise<ExperimentView[]> {
    const rows = await this.db.tx(actor, (tx) =>
      tx
        .select()
        .from(experiments)
        .where(eq(experiments.companyId, actor.companyId))
        .orderBy(desc(experiments.createdAt))
        .limit(100),
    );
    return Promise.all(rows.map((r) => this.analyse(actor, r)));
  }

  async createExperiment(actor: OptActor, input: ExperimentCreate): Promise<ExperimentView> {
    for (const v of input.variants) await this.integrations.connectionInfo(actor, v.connectionId); // must be own, active
    const row = await this.audited(
      actor,
      'experiment.create',
      actor.companyId,
      { name: input.name, metric: input.metric },
      async (tx) => {
        const [r] = await tx
          .insert(experiments)
          .values({
            companyId: actor.companyId,
            name: input.name,
            hypothesis: input.hypothesis,
            metric: input.metric,
            variants: input.variants,
            periodFrom: input.from,
            periodTo: input.to,
            status: 'running',
            createdBy: actor.userId,
          })
          .returning();
        if (!r) throw new Error('insert returned no row');
        return r;
      },
    );
    return this.analyse(actor, row);
  }

  async decideExperiment(
    actor: OptActor,
    id: string,
    input: { status: 'completed' | 'stopped'; decision: string },
  ): Promise<ExperimentView> {
    const row = await this.audited(
      actor,
      'experiment.decide',
      id,
      { status: input.status },
      async (tx) => {
        const [r] = await tx
          .update(experiments)
          .set({ status: input.status, decision: input.decision, updatedAt: new Date() })
          .where(
            and(
              eq(experiments.id, id),
              eq(experiments.companyId, actor.companyId),
              eq(experiments.status, 'running'),
            ),
          )
          .returning();
        if (!r) throw new AppException(ErrorCode.CONFLICT, 'The experiment is not running.');
        return r;
      },
    );
    return this.analyse(actor, row);
  }
}
