import { z } from 'zod';
import {
  addTotals,
  computeKpis,
  conversions,
  emptyTotals,
  type MetricTotals,
} from './analytics.js';
import { KPIS, type KpiId, type Objective } from './objectives.js';

/**
 * Media-buying analysis engine (Phase 17, ADR-0030). Pure, deterministic functions over synced
 * insights: objective-aware efficiency, health against the company's targets, creative-fatigue
 * signals, audience (ad set) comparison and budget-neutral reallocation proposals. Nothing here
 * changes a platform: proposals become approval requests only when a person asks for them.
 */

export const mediaBuyingTargetsSchema = z.strictObject({
  /** Target cost per lead / per acquisition / per install (major units of the account currency). */
  targetCpl: z.number().positive().max(1e7).nullable(),
  targetCpa: z.number().positive().max(1e7).nullable(),
  targetCpi: z.number().positive().max(1e7).nullable(),
  /** Target return on ad spend (revenue / spend). */
  targetRoas: z.number().positive().max(1000).nullable(),
  /** Minimum acceptable CTR in percent. */
  minCtr: z.number().min(0).max(100).nullable(),
  /** Frequency above which fatigue is suspected. */
  maxFrequency: z.number().min(1).max(50),
  /** CTR drop (percent, second half vs first half of the window) that signals fatigue. */
  fatigueCtrDropPct: z.number().int().min(5).max(90),
  /** Minimum results before efficiency comparisons are trusted (sample-size guard). */
  minConversions: z.number().int().min(1).max(10_000),
  /** Minimum spend (major units) before a campaign or ad set is judged. */
  minSpend: z.number().min(0).max(1e9),
  /** Largest share of a donor campaign's daily budget one proposal may move (percent). */
  maxShiftPct: z.number().int().min(5).max(50),
});
export type MediaBuyingTargets = z.infer<typeof mediaBuyingTargetsSchema>;
export const mediaBuyingTargetsUpdateSchema = mediaBuyingTargetsSchema.extend({
  version: z.number().int().min(0),
});
export const DEFAULT_MEDIA_BUYING_TARGETS: MediaBuyingTargets = {
  targetCpl: null,
  targetCpa: null,
  targetCpi: null,
  targetRoas: null,
  minCtr: null,
  maxFrequency: 3,
  fatigueCtrDropPct: 20,
  minConversions: 10,
  minSpend: 50,
  maxShiftPct: 20,
};

/** The KPI that judges efficiency for each objective (lower is better unless ROAS). */
export function efficiencyKpi(objective: Objective | null, t: MetricTotals): KpiId {
  switch (objective) {
    case 'lead_generation':
      return 'cpl';
    case 'sales':
    case 'retargeting':
      return t.revenueMicros > 0 ? 'roas' : 'cpa';
    case 'app_installs':
      return 'cpi';
    case 'traffic':
      return 'cpc';
    case 'video_views':
      return 'cost_per_thruplay';
    case 'engagement':
      return 'cpe';
    case 'awareness':
    case 'reach':
      return 'cpm';
    default:
      return 'cpc';
  }
}

export type Health = 'good' | 'watch' | 'poor' | 'no_target' | 'insufficient_data';
export interface HealthResult {
  status: Health;
  kpi: KpiId;
  value: number | null;
  target: number | null;
}

function targetFor(kpi: KpiId, t: MediaBuyingTargets): number | null {
  switch (kpi) {
    case 'cpl':
      return t.targetCpl;
    case 'cpa':
      return t.targetCpa;
    case 'cpi':
      return t.targetCpi;
    case 'roas':
      return t.targetRoas;
    default:
      return null;
  }
}

/** Good within target, watch up to 20% worse, poor beyond. Needs minimum spend and results. */
export function health(
  objective: Objective | null,
  totals: MetricTotals,
  targets: MediaBuyingTargets,
): HealthResult {
  const kpi = efficiencyKpi(objective, totals);
  const value = computeKpis(totals, objective)[kpi];
  const target = targetFor(kpi, targets);
  const result = (status: Health): HealthResult => ({ status, kpi, value, target });
  if (totals.spendMicros / 1e6 < targets.minSpend) return result('insufficient_data');
  if (
    ['cpl', 'cpa', 'cpi', 'roas'].includes(kpi) &&
    conversions(objective, totals) < targets.minConversions
  )
    return result('insufficient_data');
  if (target === null || value === null) return result('no_target');
  const ratio = KPIS[kpi].better === 'higher' ? target / value : value / target;
  return result(ratio <= 1 ? 'good' : ratio <= 1.2 ? 'watch' : 'poor');
}

export interface DailyMetrics extends MetricTotals {
  day: string;
}

export interface FatigueSignal {
  ctrFirst: number;
  ctrSecond: number;
  ctrDropPct: number;
  frequencyFirst: number | null;
  frequencySecond: number | null;
  /** True when frequency also rose above the configured maximum (stronger evidence). */
  frequencyHigh: boolean;
}

/**
 * Fatigue signal: CTR in the second half of the window dropped by at least the configured
 * percentage versus the first half, with enough impressions in both halves. Frequency above the
 * maximum strengthens the signal. Evidence, not proof: seasonality and bid changes also move CTR.
 */
export function fatigueSignal(
  daily: readonly DailyMetrics[],
  targets: MediaBuyingTargets,
  minImpressions = 2_000,
): FatigueSignal | null {
  const days = [...daily].sort((a, b) => a.day.localeCompare(b.day));
  if (days.length < 6) return null;
  const mid = Math.floor(days.length / 2);
  const sum = (rows: DailyMetrics[]) =>
    rows.reduce<MetricTotals>((a, r) => addTotals(a, r), emptyTotals());
  const first = sum(days.slice(0, mid));
  const second = sum(days.slice(mid));
  if (first.impressions < minImpressions || second.impressions < minImpressions) return null;
  const k1 = computeKpis(first);
  const k2 = computeKpis(second);
  const c1 = k1.ctr ?? 0;
  const c2 = k2.ctr ?? 0;
  if (c1 <= 0) return null;
  const drop = ((c1 - c2) / c1) * 100;
  if (drop < targets.fatigueCtrDropPct) return null;
  return {
    ctrFirst: c1,
    ctrSecond: c2,
    ctrDropPct: Math.round(drop * 10) / 10,
    frequencyFirst: k1.frequency,
    frequencySecond: k2.frequency,
    frequencyHigh: (k2.frequency ?? 0) > targets.maxFrequency,
  };
}

export interface AudienceInput {
  adSetId: string;
  adSetName: string;
  totals: MetricTotals;
}
export interface AudienceRow {
  adSetId: string;
  adSetName: string;
  spendShare: number;
  resultShare: number;
  /** resultShare / spendShare: above 1 the audience converts better than its share of spend. */
  efficiencyIndex: number | null;
  verdict: 'scale_candidate' | 'underperformer' | 'in_line' | 'insufficient_data';
  kpi: KpiId;
  value: number | null;
}

/** Compares audiences (ad sets) inside one campaign by share of spend vs share of results. */
export function audienceAnalysis(
  objective: Objective | null,
  adSets: readonly AudienceInput[],
  targets: MediaBuyingTargets,
): AudienceRow[] {
  const spend = adSets.reduce((s, a) => s + a.totals.spendMicros, 0);
  const results = adSets.reduce((s, a) => s + conversions(objective, a.totals), 0);
  return adSets.map((a) => {
    const kpi = efficiencyKpi(objective, a.totals);
    const r = conversions(objective, a.totals);
    const spendShare = spend > 0 ? a.totals.spendMicros / spend : 0;
    const resultShare = results > 0 ? r / results : 0;
    const index = spendShare > 0 ? resultShare / spendShare : null;
    const enough =
      a.totals.spendMicros / 1e6 >= targets.minSpend && results >= targets.minConversions;
    const verdict: AudienceRow['verdict'] =
      !enough || index === null
        ? 'insufficient_data'
        : index >= 1.3
          ? 'scale_candidate'
          : index <= 0.7
            ? 'underperformer'
            : 'in_line';
    return {
      adSetId: a.adSetId,
      adSetName: a.adSetName,
      spendShare,
      resultShare,
      efficiencyIndex: index === null ? null : Math.round(index * 100) / 100,
      verdict,
      kpi,
      value: computeKpis(a.totals, objective)[kpi],
    };
  });
}

export interface AllocationCampaign {
  connectionId: string;
  platform: string;
  campaignId: string;
  campaignName: string;
  objective: Objective | null;
  currency: string;
  mock: boolean;
  /** Current daily budget in micros; null when the budget is not at campaign level. */
  dailyBudgetMicros: number | null;
  totals: MetricTotals;
}
export interface AllocationProposal {
  connectionId: string;
  platform: string;
  campaignId: string;
  campaignName: string;
  currency: string;
  mock: boolean;
  direction: 'increase' | 'decrease';
  currentDailyBudgetMicros: number;
  proposedDailyBudgetMicros: number;
  kpi: KpiId;
  value: number;
  /** The counterpart campaign the budget moves from/to (budget-neutral pair). */
  pairedWith: string;
}

/**
 * Budget-neutral reallocation inside each (objective, currency) group: the least efficient
 * eligible campaign gives up to `maxShiftPct` of its daily budget to the most efficient one, pair
 * by pair, only when efficiency differs by at least 25%. Totals never increase.
 */
export function allocateBudget(
  campaigns: readonly AllocationCampaign[],
  targets: MediaBuyingTargets,
): AllocationProposal[] {
  const groups = new Map<string, { c: AllocationCampaign; kpi: KpiId; value: number }[]>();
  for (const c of campaigns) {
    if (c.dailyBudgetMicros === null || c.dailyBudgetMicros <= 0) continue;
    if (c.totals.spendMicros / 1e6 < targets.minSpend) continue;
    if (conversions(c.objective, c.totals) < targets.minConversions) continue;
    const kpi = efficiencyKpi(c.objective, c.totals);
    const value = computeKpis(c.totals, c.objective)[kpi];
    if (value === null || value <= 0) continue;
    const key = `${c.objective ?? 'other'}|${c.currency}|${kpi}`;
    const list = groups.get(key) ?? [];
    list.push({ c, kpi, value });
    groups.set(key, list);
  }
  const out: AllocationProposal[] = [];
  const round = (micros: number) => Math.round(micros / 10_000) * 10_000;
  for (const list of groups.values()) {
    if (list.length < 2) continue;
    const higherBetter = KPIS[list[0]?.kpi ?? 'cpc'].better === 'higher';
    // Best first.
    list.sort((a, b) => (higherBetter ? b.value - a.value : a.value - b.value));
    for (let i = 0, j = list.length - 1; i < j; i++, j--) {
      const best = list[i];
      const worst = list[j];
      if (!best || !worst) break;
      const gap = higherBetter ? best.value / worst.value : worst.value / best.value;
      if (gap < 1.25) break;
      const donorBudget = worst.c.dailyBudgetMicros ?? 0;
      const shift = round((donorBudget * targets.maxShiftPct) / 100);
      if (shift <= 0) continue;
      const base = (x: typeof best) => ({
        connectionId: x.c.connectionId,
        platform: x.c.platform,
        campaignId: x.c.campaignId,
        campaignName: x.c.campaignName,
        currency: x.c.currency,
        mock: x.c.mock,
        kpi: x.kpi,
        value: Math.round(x.value * 100) / 100,
        currentDailyBudgetMicros: x.c.dailyBudgetMicros ?? 0,
      });
      out.push({
        ...base(worst),
        direction: 'decrease',
        proposedDailyBudgetMicros: donorBudget - shift,
        pairedWith: best.c.campaignName,
      });
      out.push({
        ...base(best),
        direction: 'increase',
        proposedDailyBudgetMicros: (best.c.dailyBudgetMicros ?? 0) + shift,
        pairedWith: worst.c.campaignName,
      });
    }
  }
  return out;
}

export interface MediaBuyingCampaignView {
  connectionId: string;
  platform: string;
  campaignId: string;
  campaignName: string;
  objective: Objective | null;
  currency: string;
  mock: boolean;
  dailyBudgetMicros: number | null;
  kpis: Pick<
    Record<KpiId, number | null>,
    | 'spend'
    | 'ctr'
    | 'cpl'
    | 'cpa'
    | 'roas'
    | 'cpi'
    | 'conversion_rate'
    | 'frequency'
    | 'cpm'
    | 'cpc'
  >;
  conversions: number;
  health: HealthResult;
  fatigue: FatigueSignal | null;
  audiences: AudienceRow[];
}
export interface MediaBuyingAnalysis {
  range: { from: string; to: string };
  targets: MediaBuyingTargets;
  mock: boolean;
  campaigns: MediaBuyingCampaignView[];
  allocation: AllocationProposal[];
  /** Platforms whose adapters do not report ad-set insights (no audience analysis there). */
  audienceUnavailable: string[];
}
