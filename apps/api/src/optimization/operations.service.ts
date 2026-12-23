import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { and, desc, eq, lt } from 'drizzle-orm';
import {
  DEFAULT_OPERATIONS_SETTINGS,
  ErrorCode,
  OBJECTIVES,
  Permission,
  buildActionPlan,
  isAdPlatform,
  monitor,
  operationsSettingsSchema,
  type ActionPlanSummary,
  type ActionPlanView,
  type Objective,
  type OperationsSettings,
  type OpsAd,
  type OpsCampaign,
  type OpsDay,
  type OpsSignal,
  type PlanItem,
} from '@amos/shared';
import { AppException } from '../common/errors/app.exception.js';
import type { RequestMeta } from '../common/http/request-meta.js';
import { AuditService } from '../audit/audit.service.js';
import { ApprovalsService } from '../approvals/approvals.service.js';
import { SpendControlsService } from '../campaigns/spend-controls.service.js';
import { Db } from '../database/db.service.js';
import { actionPlans } from '../database/schema/index.js';
import { IntegrationsService } from '../integrations/integrations.service.js';
import { JobsService, type Job } from '../jobs/jobs.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { ResourcesService } from '../resources/resources.service.js';
import { IntelligenceService } from './intelligence.service.js';
import { OptimizationService } from './optimization.service.js';

export const OPERATIONS_JOB = 'operations_monitor';
const DAY_MS = 86_400_000;
const WINDOW_DAYS = 21;
const SYSTEM_META: RequestMeta = {
  ip: null,
  userAgent: 'amos-scheduler',
  requestId: 'operations-monitor',
};
const iso = (d: Date) => d.toISOString().slice(0, 10);

interface Actor {
  companyId: string;
  userId: string;
  meta: RequestMeta;
}

/** Objective results used by the monitor: leads, purchases or installs, else none. */
function results(objective: string, r: { leads: number; purchases: number; installs: number }) {
  if (objective === 'lead_generation') return r.leads;
  if (objective === 'sales' || objective === 'retargeting') return r.purchases;
  if (objective === 'app_installs') return r.installs;
  return 0;
}
const asObjective = (o: string): Objective | null =>
  (OBJECTIVES as readonly string[]).includes(o) ? (o as Objective) : null;

/**
 * Autonomous operations (Phase 22, ADR-0035): a daily monitoring job turns stored insights into
 * signals (anomalies, deterioration, ad-level creative fatigue) and a stored action plan, and
 * alerts optimisation managers about critical signals. It never changes a platform: acting goes
 * through approvals, the spend guard, the emergency stop and the live-write gate.
 */
@Injectable()
export class OperationsService implements OnModuleInit {
  private readonly log = new Logger(OperationsService.name);

  constructor(
    private readonly db: Db,
    private readonly audit: AuditService,
    private readonly integrations: IntegrationsService,
    private readonly resources: ResourcesService,
    private readonly optimization: OptimizationService,
    private readonly intelligence: IntelligenceService,
    private readonly approvals: ApprovalsService,
    private readonly spend: SpendControlsService,
    private readonly notifications: NotificationsService,
    private readonly jobs: JobsService,
  ) {}

  onModuleInit(): void {
    this.jobs.register(OPERATIONS_JOB, (job) => this.scheduled(job));
  }

  async settings(actor: { companyId: string; userId: string }): Promise<OperationsSettings> {
    const r = await this.resources.getSingleton(
      { ...actor, permissions: [Permission.CAMPAIGNS_READ] },
      'operations_settings',
    );
    const parsed = operationsSettingsSchema.safeParse(r?.data ?? {});
    return parsed.success ? parsed.data : DEFAULT_OPERATIONS_SETTINGS;
  }

  /** Current signals and plan without storing anything (read-only preview). */
  async preview(actor: Actor): Promise<{ signals: OpsSignal[]; items: PlanItem[]; mock: boolean }> {
    const s = await this.settings(actor);
    const to = new Date();
    const range = { from: iso(new Date(to.getTime() - (WINDOW_DAYS - 1) * DAY_MS)), to: iso(to) };
    const [rows, adRows] = [
      await this.integrations.insights(actor, range),
      await this.integrations.adLevelInsights(actor, range),
    ];
    const day = (r: {
      day: string;
      spendMicros: number;
      impressions: number;
      clicks: number;
      objective: string;
      leads: number;
      purchases: number;
      installs: number;
    }): OpsDay => ({
      day: r.day,
      spend: r.spendMicros / 1_000_000,
      impressions: r.impressions,
      clicks: r.clicks,
      results: results(r.objective, r),
    });
    const campaigns = new Map<string, OpsCampaign>();
    for (const r of rows) {
      if (!isAdPlatform(r.platform)) continue;
      const key = `${r.connectionId}:${r.campaignId}`;
      const c = campaigns.get(key) ?? {
        platform: r.platform,
        connectionId: r.connectionId,
        campaignId: r.campaignId,
        campaignName: r.campaignName,
        objective: asObjective(r.objective),
        currency: r.currency,
        mock: r.mock,
        days: [],
      };
      c.days.push(day(r));
      campaigns.set(key, c);
    }
    const ads = new Map<string, OpsAd>();
    for (const r of adRows) {
      if (!isAdPlatform(r.platform)) continue;
      const key = `${r.connectionId}:${r.adId}`;
      const a = ads.get(key) ?? {
        platform: r.platform,
        connectionId: r.connectionId,
        campaignId: r.campaignId,
        campaignName: r.campaignName,
        adId: r.adId,
        adName: r.adName,
        mock: r.mock,
        days: [],
      };
      a.days.push(day(r));
      ads.set(key, a);
    }
    const signals = monitor([...campaigns.values()], [...ads.values()], s);
    const reader = { companyId: actor.companyId, userId: actor.userId };
    const items = buildActionPlan(signals, {
      emergencyStop: (await this.spend.view(reader)).emergencyStop,
      pendingApprovals: await this.approvals.pendingCount(reader),
      openRecommendations: (await this.optimization.list(reader, 'open')).length,
      decisionsDue: await this.intelligence.dueCount(reader),
    });
    return {
      signals,
      items,
      mock: rows.some((r) => r.mock) || adRows.some((r) => r.mock),
    };
  }

  /** Builds and stores today's plan; notifies on critical signals; schedules the next run. */
  async run(actor: Actor, trigger: 'schedule' | 'manual'): Promise<ActionPlanView> {
    const s = await this.settings(actor);
    const p = await this.preview(actor);
    const critical = p.signals.filter((x) => x.severity === 'critical');
    const row = await this.db.tx(actor, async (tx) => {
      // Escalation rule: a critical signal that was already critical in the previous day's plan
      // also alerts the company's owners and admins (members:manage).
      const [prev] = await tx
        .select({ signals: actionPlans.signals })
        .from(actionPlans)
        .where(
          and(eq(actionPlans.companyId, actor.companyId), lt(actionPlans.day, iso(new Date()))),
        )
        .orderBy(desc(actionPlans.day), desc(actionPlans.createdAt))
        .limit(1);
      const subjectKey = (x: OpsSignal) => `${x.kind}:${x.connectionId}:${x.adId ?? x.campaignId}`;
      const before = new Set(
        ((prev?.signals ?? []) as OpsSignal[])
          .filter((x) => x.severity === 'critical')
          .map(subjectKey),
      );
      const persistent = critical.filter((x) => before.has(subjectKey(x)));
      const [r] = await tx
        .insert(actionPlans)
        .values({
          companyId: actor.companyId,
          day: iso(new Date()),
          mock: p.mock,
          signals: p.signals,
          items: p.items,
          trigger,
          createdBy: actor.userId || null,
        })
        .returning();
      if (!r) throw new Error('insert failed');
      if (critical.length)
        await this.notifications.toPermission(tx, actor.companyId, Permission.OPTIMIZATION_MANAGE, {
          kind: 'operations_alert',
          params: { critical: critical.length, items: p.items.length, mock: p.mock },
          link: 'operations',
        });
      if (persistent.length)
        await this.notifications.toPermission(tx, actor.companyId, Permission.MEMBERS_MANAGE, {
          kind: 'operations_escalation',
          params: { persistent: persistent.length, mock: p.mock },
          link: 'operations',
        });
      if (s.monitoringEnabled)
        await this.jobs.ensure(tx, {
          companyId: actor.companyId,
          kind: OPERATIONS_JOB,
          targetId: actor.companyId,
          runAt: new Date(Date.now() + DAY_MS),
        });
      else await this.jobs.cancel(tx, actor.companyId, [OPERATIONS_JOB]);
      await this.audit.record(
        tx,
        {
          action: 'operations.plan',
          companyId: actor.companyId,
          actorUserId: actor.userId || null,
          targetType: 'action_plan',
          targetId: r.id,
          metadata: {
            trigger,
            signals: p.signals.length,
            critical: critical.length,
            escalated: persistent.length,
            items: p.items.length,
            mock: p.mock,
          },
        },
        actor.meta,
      );
      return r;
    });
    return this.view(row);
  }

  private async scheduled(job: Job): Promise<void> {
    const actor: Actor = { companyId: job.companyId, userId: '', meta: SYSTEM_META };
    if (!(await this.settings(actor)).monitoringEnabled) return;
    try {
      await this.run(actor, 'schedule');
    } catch (e) {
      this.log.warn(`Operations monitor failed for ${job.companyId}: ${String(e)}`);
      // Keep monitoring alive after a transient failure.
      await this.db.tx({ companyId: job.companyId }, (tx) =>
        this.jobs.ensure(tx, {
          companyId: job.companyId,
          kind: OPERATIONS_JOB,
          targetId: job.companyId,
          runAt: new Date(Date.now() + DAY_MS),
        }),
      );
    }
  }

  async plans(actor: { companyId: string; userId: string }): Promise<ActionPlanSummary[]> {
    const rows = await this.db.tx(actor, (tx) =>
      tx
        .select()
        .from(actionPlans)
        .where(eq(actionPlans.companyId, actor.companyId))
        .orderBy(desc(actionPlans.createdAt), desc(actionPlans.id))
        .limit(60),
    );
    return rows.map((r) => ({
      id: r.id,
      day: r.day,
      trigger: r.trigger,
      mock: r.mock,
      critical: (r.signals as OpsSignal[]).filter((x) => x.severity === 'critical').length,
      items: r.items.length,
      createdAt: r.createdAt.toISOString(),
    }));
  }

  async plan(actor: { companyId: string; userId: string }, id: string): Promise<ActionPlanView> {
    const [r] = await this.db.tx(actor, (tx) =>
      tx
        .select()
        .from(actionPlans)
        .where(and(eq(actionPlans.id, id), eq(actionPlans.companyId, actor.companyId))),
    );
    if (!r) throw new AppException(ErrorCode.NOT_FOUND, 'Plan not found.');
    return this.view(r);
  }

  private view(r: typeof actionPlans.$inferSelect): ActionPlanView {
    return {
      id: r.id,
      day: r.day,
      trigger: r.trigger,
      mock: r.mock,
      signals: r.signals as OpsSignal[],
      items: r.items as PlanItem[],
      createdAt: r.createdAt.toISOString(),
    };
  }
}
