import { Injectable, Logger } from '@nestjs/common';
import {
  addTotals,
  allocateBudget,
  audienceAnalysis,
  computeKpis,
  conversions,
  DEFAULT_MEDIA_BUYING_TARGETS,
  emptyTotals,
  fatigueSignal,
  health,
  mediaBuyingTargetsSchema,
  OBJECTIVES,
  Permission,
  type AllocationCampaign,
  type DailyMetrics,
  type MediaBuyingAnalysis,
  type MediaBuyingTargets,
  type MetricTotals,
  type Objective,
} from '@amos/shared';
import { Db } from '../database/db.service.js';
import { IntegrationsService } from '../integrations/integrations.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { ResourcesService } from '../resources/resources.service.js';

const DAY_MS = 86_400_000;
const iso = (d: Date) => d.toISOString().slice(0, 10);
const READ_TARGETS = [Permission.CAMPAIGNS_READ] as const;

type Actor = { companyId: string; userId: string };
const toObjective = (o: string): Objective | null =>
  (OBJECTIVES as readonly string[]).includes(o) ? (o as Objective) : null;
const totalsOf = (r: MetricTotals): MetricTotals => ({
  impressions: r.impressions,
  reach: r.reach,
  clicks: r.clicks,
  landingPageViews: r.landingPageViews,
  engagements: r.engagements,
  videoViews: r.videoViews,
  thruplays: r.thruplays,
  leads: r.leads,
  purchases: r.purchases,
  installs: r.installs,
  spendMicros: r.spendMicros,
  revenueMicros: r.revenueMicros,
});

/**
 * Media-buying analysis and monitoring (ADR-0030): objective-aware KPIs and health against the
 * company's targets, fatigue signals, audience comparison and budget-neutral reallocation
 * proposals. Read-only: proposals are turned into approval requests by a person, through the
 * same guarded path as every budget change.
 */
@Injectable()
export class MediaBuyingService {
  private readonly log = new Logger('MediaBuying');

  constructor(
    private readonly db: Db,
    private readonly integrations: IntegrationsService,
    private readonly resources: ResourcesService,
    private readonly notifications: NotificationsService,
  ) {}

  async targets(actor: Actor): Promise<MediaBuyingTargets> {
    const row = await this.resources.getSingleton(
      { ...actor, permissions: READ_TARGETS },
      'media_buying_targets',
    );
    const parsed = mediaBuyingTargetsSchema.safeParse({
      ...DEFAULT_MEDIA_BUYING_TARGETS,
      ...(row?.data ?? {}),
    });
    return parsed.success ? parsed.data : DEFAULT_MEDIA_BUYING_TARGETS;
  }

  async analyze(actor: Actor, days: number): Promise<MediaBuyingAnalysis> {
    const to = new Date();
    const range = { from: iso(new Date(to.getTime() - (days - 1) * DAY_MS)), to: iso(to) };
    const targets = await this.targets(actor);
    const rows = await this.integrations.insights(actor, range);
    const adSetRows = await this.integrations.adSetInsights(actor, range);

    const campaigns = new Map<
      string,
      {
        connectionId: string;
        platform: string;
        campaignId: string;
        campaignName: string;
        objective: Objective | null;
        currency: string;
        mock: boolean;
        daily: DailyMetrics[];
        totals: MetricTotals;
      }
    >();
    for (const r of rows) {
      const key = `${r.connectionId}:${r.campaignId}`;
      const c = campaigns.get(key) ?? {
        connectionId: r.connectionId,
        platform: r.platform,
        campaignId: r.campaignId,
        campaignName: r.campaignName,
        objective: toObjective(r.objective),
        currency: r.currency,
        mock: r.mock,
        daily: [],
        totals: emptyTotals(),
      };
      const t = totalsOf(r);
      c.daily.push({ ...t, day: r.day });
      c.totals = addTotals(c.totals, t);
      campaigns.set(key, c);
    }

    const adSets = new Map<string, Map<string, { name: string; totals: MetricTotals }>>();
    for (const r of adSetRows) {
      const key = `${r.connectionId}:${r.campaignId}`;
      const m = adSets.get(key) ?? new Map<string, { name: string; totals: MetricTotals }>();
      const a = m.get(r.adSetId) ?? { name: r.adSetName, totals: emptyTotals() };
      a.totals = addTotals(a.totals, totalsOf(r));
      m.set(r.adSetId, a);
      adSets.set(key, m);
    }

    // Current campaign budgets from the platform (read-only structure call per connection).
    const budgets = new Map<string, number | null>();
    for (const connectionId of new Set([...campaigns.values()].map((c) => c.connectionId))) {
      try {
        for (const e of await this.integrations.structure(actor, connectionId))
          if (e.level === 'campaign')
            budgets.set(
              `${connectionId}:${e.id}`,
              e.dailyBudget === null ? null : Math.round(e.dailyBudget * 1_000_000),
            );
      } catch (err) {
        // Without budgets there is no reallocation for this connection; analysis still works.
        this.log.warn(`Structure unavailable for ${connectionId}: ${String(err)}`);
      }
    }

    const views = [...campaigns.entries()].map(([key, c]) => {
      const k = computeKpis(c.totals, c.objective);
      const audiences = [...(adSets.get(key)?.entries() ?? [])].map(([adSetId, a]) => ({
        adSetId,
        adSetName: a.name,
        totals: a.totals,
      }));
      return {
        connectionId: c.connectionId,
        platform: c.platform,
        campaignId: c.campaignId,
        campaignName: c.campaignName,
        objective: c.objective,
        currency: c.currency,
        mock: c.mock,
        dailyBudgetMicros: budgets.get(key) ?? null,
        kpis: {
          spend: k.spend,
          ctr: k.ctr,
          cpl: k.cpl,
          cpa: k.cpa,
          roas: k.roas,
          cpi: k.cpi,
          conversion_rate: k.conversion_rate,
          frequency: k.frequency,
          cpm: k.cpm,
          cpc: k.cpc,
        },
        conversions: conversions(c.objective, c.totals),
        health: health(c.objective, c.totals, targets),
        fatigue: fatigueSignal(c.daily, targets),
        audiences: audiences.length ? audienceAnalysis(c.objective, audiences, targets) : [],
      };
    });
    const allocationInput: AllocationCampaign[] = [...campaigns.entries()].map(([key, c]) => ({
      connectionId: c.connectionId,
      platform: c.platform,
      campaignId: c.campaignId,
      campaignName: c.campaignName,
      objective: c.objective,
      currency: c.currency,
      mock: c.mock,
      dailyBudgetMicros: budgets.get(key) ?? null,
      totals: c.totals,
    }));
    const withAdSets = new Set(adSetRows.map((r) => r.platform));
    return {
      range,
      targets,
      mock: views.some((v) => v.mock),
      campaigns: views,
      allocation: allocateBudget(allocationInput, targets),
      audienceUnavailable: [...new Set(views.map((v) => v.platform))].filter(
        (p) => !withAdSets.has(p),
      ),
    };
  }

  /**
   * Continuous monitoring (runs with the scheduled optimizer): notifies spend approvers once per
   * day about campaigns with fatigue signals or poor health. Never changes anything.
   */
  async monitor(actor: Actor): Promise<{ alerts: number }> {
    const analysis = await this.analyze(actor, 14);
    const flagged = analysis.campaigns.filter(
      (c) => c.fatigue !== null || c.health.status === 'poor',
    );
    if (!flagged.length) return { alerts: 0 };
    await this.db.tx({ companyId: actor.companyId }, async (tx) => {
      await this.notifications.toPermission(tx, actor.companyId, Permission.OPTIMIZATION_MANAGE, {
        kind: 'performance_alert',
        params: {
          count: flagged.length,
          fatigue: flagged.filter((c) => c.fatigue).length,
          poor: flagged.filter((c) => c.health.status === 'poor').length,
          mock: analysis.mock,
        },
        link: 'media-buying',
      });
    });
    return { alerts: flagged.length };
  }
}
