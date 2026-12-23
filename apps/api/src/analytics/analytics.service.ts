import { Injectable } from '@nestjs/common';
import { and, asc, eq, gte, lte, sql } from 'drizzle-orm';
import {
  addTotals,
  asObjective,
  conversions,
  csvRow,
  emptyTotals,
  previousPeriod,
  scorecard,
  computeKpis,
  type AdPlatform,
  type AnalyticsOverview,
  type CampaignPerformance,
  type MetricTotals,
  type Objective,
} from '@amos/shared';
import { CrmService } from '../crm/crm.service.js';
import { Db } from '../database/db.service.js';
import { adInsights } from '../database/schema/index.js';

interface Filters {
  from: string;
  to: string;
  platform?: AdPlatform | undefined;
  objective?: Objective | undefined;
}

const sums = {
  impressions: sql<string>`sum(${adInsights.impressions})`,
  reach: sql<string>`sum(${adInsights.reach})`,
  clicks: sql<string>`sum(${adInsights.clicks})`,
  landingPageViews: sql<string>`sum(${adInsights.landingPageViews})`,
  engagements: sql<string>`sum(${adInsights.engagements})`,
  videoViews: sql<string>`sum(${adInsights.videoViews})`,
  thruplays: sql<string>`sum(${adInsights.thruplays})`,
  leads: sql<string>`sum(${adInsights.leads})`,
  purchases: sql<string>`sum(${adInsights.purchases})`,
  installs: sql<string>`sum(${adInsights.installs})`,
  spendMicros: sql<string>`sum(${adInsights.spendMicros})`,
  revenueMicros: sql<string>`sum(${adInsights.revenueMicros})`,
};
type SumRow = Record<keyof typeof sums, string | null>;
const toTotals = (r: SumRow): MetricTotals => {
  const t = emptyTotals();
  for (const k of Object.keys(sums) as (keyof typeof sums)[]) t[k] = Number(r[k] ?? 0);
  return t;
};

/**
 * Objective-aware analytics over synced insights (ADR-0019). Aggregation happens in PostgreSQL
 * under RLS; KPIs come from the shared, fixture-tested engine so API, UI and reports agree.
 */
@Injectable()
export class AnalyticsService {
  constructor(
    private readonly db: Db,
    private readonly crm: CrmService,
  ) {}

  /** Per-campaign summed metrics (with CRM counts when present) for a period. */
  async campaignTotals(actor: { companyId: string; userId: string }, f: Filters) {
    const rows = await this.db.tx(actor, (tx) =>
      tx
        .select({
          connectionId: adInsights.connectionId,
          platform: adInsights.platform,
          campaignId: adInsights.campaignId,
          campaignName: sql<string>`max(${adInsights.campaignName})`,
          objective: sql<string>`max(${adInsights.objective})`,
          currency: sql<string>`max(${adInsights.currency})`,
          mock: sql<boolean>`bool_or(${adInsights.mock})`,
          days: sql<string>`count(distinct ${adInsights.day})`,
          ...sums,
        })
        .from(adInsights)
        .where(
          and(
            eq(adInsights.companyId, actor.companyId),
            gte(adInsights.day, f.from),
            lte(adInsights.day, f.to),
            f.platform ? eq(adInsights.platform, f.platform) : undefined,
            f.objective ? eq(adInsights.objective, f.objective) : undefined,
          ),
        )
        .groupBy(adInsights.connectionId, adInsights.platform, adInsights.campaignId)
        .orderBy(asc(sql`max(${adInsights.campaignName})`))
        .limit(2000),
    );
    // CRM outcomes (Phase 10) join on the ad platform's campaign id; only present when the company
    // has CRM leads in the period, so KPIs stay "—" rather than a misleading 0 without CRM data.
    const crm = await this.crm.campaignCounts(actor, f);
    return rows.map((r) => {
      const totals = toTotals(r);
      if (crm)
        Object.assign(
          totals,
          crm.get(`${r.platform}:${r.campaignId}`) ?? {
            crmLeads: 0,
            qualifiedLeads: 0,
            newCustomers: 0,
          },
        );
      return { ...r, days: Number(r.days), objective: asObjective(r.objective), totals };
    });
  }

  async overview(
    actor: { companyId: string; userId: string },
    f: Filters & { compare?: boolean },
  ): Promise<AnalyticsOverview> {
    const current = await this.campaignTotals(actor, f);
    const prevRange = f.compare === false ? null : previousPeriod(f);
    const previous = prevRange ? await this.campaignTotals(actor, { ...f, ...prevRange }) : [];
    const groupTotals = (rows: typeof current) => {
      const m = new Map<Objective | null, MetricTotals>();
      for (const r of rows)
        m.set(r.objective, addTotals(m.get(r.objective) ?? emptyTotals(), r.totals));
      return m;
    };
    const cur = groupTotals(current);
    const prev = groupTotals(previous);
    const prevByCampaign = new Map(
      previous.map((r) => [`${r.connectionId}:${r.campaignId}`, r.totals]),
    );
    const campaigns: CampaignPerformance[] = current.map((r) => ({
      connectionId: r.connectionId,
      platform: r.platform,
      campaignId: r.campaignId,
      campaignName: r.campaignName,
      objective: r.objective,
      currency: r.currency,
      mock: r.mock,
      totals: r.totals,
      scorecard: scorecard(
        r.objective,
        r.totals,
        prevByCampaign.get(`${r.connectionId}:${r.campaignId}`),
      ),
    }));
    const daily = await this.daily(actor, f);
    return {
      range: { from: f.from, to: f.to },
      previousRange: prevRange,
      currencies: [...new Set(current.map((r) => r.currency))].sort(),
      mock: current.some((r) => r.mock),
      byObjective: [...cur.entries()]
        .sort(([a], [b]) => String(a).localeCompare(String(b)))
        .map(([objective, totals]) => scorecard(objective, totals, prev.get(objective))),
      totals: current.reduce((acc, r) => addTotals(acc, r.totals), emptyTotals()),
      campaigns,
      daily,
    };
  }

  private async daily(actor: { companyId: string; userId: string }, f: Filters) {
    const rows = await this.db.tx(actor, (tx) =>
      tx
        .select({ day: adInsights.day, ...sums })
        .from(adInsights)
        .where(
          and(
            eq(adInsights.companyId, actor.companyId),
            gte(adInsights.day, f.from),
            lte(adInsights.day, f.to),
            f.platform ? eq(adInsights.platform, f.platform) : undefined,
            f.objective ? eq(adInsights.objective, f.objective) : undefined,
          ),
        )
        .groupBy(adInsights.day)
        .orderBy(asc(adInsights.day)),
    );
    return rows.map((r) => {
      const t = toTotals(r);
      return {
        day: r.day,
        spendMicros: t.spendMicros,
        impressions: t.impressions,
        conversions: conversions(f.objective ?? null, t),
      };
    });
  }

  /** CSV export (formula-injection safe). One row per campaign with raw totals and core KPIs. */
  async exportCsv(actor: { companyId: string; userId: string }, f: Filters): Promise<string> {
    const rows = await this.campaignTotals(actor, f);
    const header = [
      'platform',
      'campaign_id',
      'campaign_name',
      'objective',
      'currency',
      'mock',
      'impressions',
      'reach_sum_upper_bound',
      'clicks',
      'engagements',
      'video_views',
      'thruplays',
      'leads',
      'purchases',
      'installs',
      'spend',
      'revenue',
      'ctr_percent',
      'cpc',
      'cpm',
      'cpl',
      'cpa',
      'roas',
      'cpi',
    ];
    const round = (v: number | null) => (v === null ? '' : Math.round(v * 10_000) / 10_000);
    const lines = rows.map((r) => {
      const k = computeKpis(r.totals, r.objective);
      return csvRow([
        r.platform,
        r.campaignId,
        r.campaignName,
        r.objective ?? '',
        r.currency,
        r.mock ? 'synthetic' : 'live',
        r.totals.impressions,
        r.totals.reach,
        r.totals.clicks,
        r.totals.engagements,
        r.totals.videoViews,
        r.totals.thruplays,
        r.totals.leads,
        r.totals.purchases,
        r.totals.installs,
        round(k.spend),
        round(k.revenue),
        round(k.ctr),
        round(k.cpc),
        round(k.cpm),
        round(k.cpl),
        round(k.cpa),
        round(k.roas),
        round(k.cpi),
      ]);
    });
    // UTF-8 BOM so spreadsheet apps read Arabic campaign names correctly.
    return `\uFEFF${[csvRow(header), ...lines].join('\r\n')}\r\n`;
  }
}
