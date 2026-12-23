import { z } from 'zod';
import { AD_PLATFORMS, type AdPlatform } from './ads.js';
import type { Objective } from './objectives.js';
import { impactAmount, type ExpectedImpact, type ImpactKind, type RiskCode } from './explain.js';

/**
 * Autonomous operations (Phase 22, ADR-0035): continuous monitoring signals and the daily action
 * plan built from them.
 *
 * - Anomalies compare the latest complete day with a robust baseline (median and median absolute
 *   deviation of the days before it), so one unusual day in the baseline does not hide or invent
 *   a signal.
 * - Deterioration compares the last 7 days with the 7 before, on the KPI that judges the
 *   campaign's objective.
 * - Creative fatigue is measured per ad: click-through rate in the second half of the window
 *   against the first half, with enough impressions in both.
 *
 * Signals never change anything. Plan items say what a person should do; platform changes still
 * go through approvals, the spend guard and the live-write gate.
 */

// ---- settings ----------------------------------------------------------------------------------
export const DEFAULT_OPERATIONS_SETTINGS = {
  monitoringEnabled: true,
  /** Latest-day spend at or above this multiple of the baseline median is a spike. */
  spendSpikeMultiple: 2,
  /** Cost per result this much worse than baseline (percent) is a cost spike. */
  costSpikePct: 75,
  /** CTR this much below baseline (percent) on the latest day is a CTR drop. */
  ctrDropPct: 50,
  /** Week-over-week worsening of the objective KPI (percent) that counts as deterioration. */
  deteriorationPct: 25,
  /** Second-half CTR this much below first-half CTR (percent) is ad fatigue. */
  adFatigueCtrDropPct: 30,
  /** Minimum impressions per compared period for CTR-based signals. */
  minImpressions: 1000,
  /** Minimum spend (major units) on the compared day or week for cost signals. */
  minSpend: 20,
};
export type OperationsSettings = typeof DEFAULT_OPERATIONS_SETTINGS;
export const operationsSettingsSchema = z.object({
  monitoringEnabled: z.boolean().default(true),
  spendSpikeMultiple: z.number().min(1.2).max(20).default(2),
  costSpikePct: z.number().int().min(10).max(500).default(75),
  ctrDropPct: z.number().int().min(10).max(95).default(50),
  deteriorationPct: z.number().int().min(5).max(200).default(25),
  adFatigueCtrDropPct: z.number().int().min(5).max(95).default(30),
  minImpressions: z.number().int().min(100).max(10_000_000).default(1000),
  minSpend: z.number().min(0).max(1e9).default(20),
});

// ---- inputs ------------------------------------------------------------------------------------
export interface OpsDay {
  day: string;
  spend: number;
  impressions: number;
  clicks: number;
  /** Objective results (leads, purchases, installs…); 0 for attention objectives. */
  results: number;
}
export interface OpsCampaign {
  platform: AdPlatform;
  connectionId: string;
  campaignId: string;
  campaignName: string;
  objective: Objective | null;
  currency: string;
  mock: boolean;
  days: OpsDay[];
}
export interface OpsAd {
  platform: AdPlatform;
  connectionId: string;
  campaignId: string;
  campaignName: string;
  adId: string;
  adName: string;
  mock: boolean;
  days: OpsDay[];
}

// ---- signals -----------------------------------------------------------------------------------
export const SIGNAL_KINDS = [
  'spend_spike',
  'results_drop',
  'cost_spike',
  'ctr_drop',
  'delivery_stopped',
  'deterioration',
  'creative_fatigue',
] as const;
export type SignalKind = (typeof SIGNAL_KINDS)[number];
export type Severity = 'critical' | 'warning' | 'info';

export interface OpsSignal {
  /** Stable per day and subject: the same situation on the same day keeps its id. */
  id: string;
  kind: SignalKind;
  severity: Severity;
  platform: AdPlatform;
  connectionId: string;
  campaignId: string;
  campaignName: string;
  adId: string | null;
  adName: string | null;
  day: string;
  /** What was observed and what it was compared with. */
  metric: 'spend' | 'cost_per_result' | 'ctr' | 'results' | 'cpc' | 'cpm';
  value: number | null;
  baseline: number | null;
  changePct: number | null;
  currency: string | null;
  mock: boolean;
}

const r2 = (v: number) => Math.round(v * 100) / 100;
const pct = (v: number, base: number) => (base === 0 ? null : r2(((v - base) / base) * 100));
const median = (xs: number[]) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? (s[m] as number) : ((s[m - 1] as number) + (s[m] as number)) / 2;
};
const sum = (days: OpsDay[], k: keyof Omit<OpsDay, 'day'>) => days.reduce((a, d) => a + d[k], 0);
const ATTENTION: readonly (Objective | null)[] = [
  'awareness',
  'reach',
  'traffic',
  'engagement',
  'video_views',
];

/** Cost KPI for a period: cost per result, CPC (traffic) or CPM (awareness and reach). */
function costKpi(
  objective: Objective | null,
  days: OpsDay[],
): { metric: OpsSignal['metric']; value: number | null } {
  const spend = sum(days, 'spend');
  if (objective === 'traffic' || objective === 'engagement') {
    const clicks = sum(days, 'clicks');
    return { metric: 'cpc', value: clicks ? spend / clicks : null };
  }
  if (ATTENTION.includes(objective)) {
    const imp = sum(days, 'impressions');
    return { metric: 'cpm', value: imp ? (spend / imp) * 1000 : null };
  }
  const results = sum(days, 'results');
  return { metric: 'cost_per_result', value: results ? spend / results : null };
}

function sortedDays(days: OpsDay[]): OpsDay[] {
  return [...days].sort((a, b) => a.day.localeCompare(b.day));
}

/** Latest-day anomalies against the robust baseline of up to 14 earlier days (needs 5). */
export function detectAnomalies(c: OpsCampaign, s: OperationsSettings): OpsSignal[] {
  const days = sortedDays(c.days);
  const latest = days.at(-1);
  const base = days.slice(-15, -1);
  if (!latest || base.length < 5) return [];
  const out: OpsSignal[] = [];
  const sig = (
    kind: SignalKind,
    severity: Severity,
    metric: OpsSignal['metric'],
    value: number | null,
    baseline: number | null,
  ) =>
    out.push({
      id: `${latest.day}:${kind}:${c.connectionId}:${c.campaignId}`,
      kind,
      severity,
      platform: c.platform,
      connectionId: c.connectionId,
      campaignId: c.campaignId,
      campaignName: c.campaignName,
      adId: null,
      adName: null,
      day: latest.day,
      metric,
      value: value === null ? null : r2(value),
      baseline: baseline === null ? null : r2(baseline),
      changePct: value === null || baseline === null ? null : pct(value, baseline),
      currency: metric === 'ctr' || metric === 'results' ? null : c.currency,
      mock: c.mock,
    });

  const spends = base.map((d) => d.spend);
  const med = median(spends);
  const mad = median(spends.map((x) => Math.abs(x - med))) * 1.4826;
  if (med > 0 && latest.spend >= s.minSpend) {
    const limit = Math.max(med * s.spendSpikeMultiple, med + 4 * mad);
    if (latest.spend >= limit)
      sig(
        'spend_spike',
        latest.spend >= med * s.spendSpikeMultiple * 1.5 ? 'critical' : 'warning',
        'spend',
        latest.spend,
        med,
      );
  }
  if (med >= s.minSpend && latest.spend === 0) sig('delivery_stopped', 'info', 'spend', 0, med);

  if (!ATTENTION.includes(c.objective)) {
    const baseResults = sum(base, 'results') / base.length;
    if (baseResults >= 3 && latest.results === 0 && latest.spend >= s.minSpend)
      sig('results_drop', 'critical', 'results', 0, baseResults);
    else if (latest.results > 0 && latest.spend >= s.minSpend) {
      const now = latest.spend / latest.results;
      const before = costKpi(c.objective, base).value;
      if (before !== null && now >= before * (1 + s.costSpikePct / 100))
        sig('cost_spike', 'warning', 'cost_per_result', now, before);
    }
  }

  const baseImp = sum(base, 'impressions');
  if (latest.impressions >= s.minImpressions && baseImp >= s.minImpressions) {
    const ctr = (latest.clicks / latest.impressions) * 100;
    const before = (sum(base, 'clicks') / baseImp) * 100;
    if (before > 0 && ctr <= before * (1 - s.ctrDropPct / 100))
      sig('ctr_drop', 'warning', 'ctr', ctr, before);
  }
  return out;
}

/** Last 7 days against the 7 before on the objective's cost KPI. */
export function detectDeterioration(c: OpsCampaign, s: OperationsSettings): OpsSignal | null {
  const days = sortedDays(c.days);
  if (days.length < 14) return null;
  const recent = days.slice(-7);
  const prior = days.slice(-14, -7);
  if (sum(recent, 'spend') < s.minSpend || sum(prior, 'spend') < s.minSpend) return null;
  const now = costKpi(c.objective, recent);
  const before = costKpi(c.objective, prior);
  if (now.value === null || before.value === null || before.value === 0) return null;
  if (now.value < before.value * (1 + s.deteriorationPct / 100)) return null;
  const last = recent.at(-1)?.day ?? '';
  return {
    id: `${last}:deterioration:${c.connectionId}:${c.campaignId}`,
    kind: 'deterioration',
    severity:
      now.value >= before.value * (1 + (2 * s.deteriorationPct) / 100) ? 'critical' : 'warning',
    platform: c.platform,
    connectionId: c.connectionId,
    campaignId: c.campaignId,
    campaignName: c.campaignName,
    adId: null,
    adName: null,
    day: last,
    metric: now.metric,
    value: r2(now.value),
    baseline: r2(before.value),
    changePct: pct(now.value, before.value),
    currency: c.currency,
    mock: c.mock,
  };
}

/** Creative fatigue for one ad: CTR in the second half of the window against the first half. */
export function detectAdFatigue(a: OpsAd, s: OperationsSettings): OpsSignal | null {
  const days = sortedDays(a.days);
  if (days.length < 6) return null;
  const half = Math.floor(days.length / 2);
  const first = days.slice(0, half);
  const second = days.slice(days.length - half);
  const i1 = sum(first, 'impressions');
  const i2 = sum(second, 'impressions');
  if (i1 < s.minImpressions || i2 < s.minImpressions) return null;
  const ctr1 = (sum(first, 'clicks') / i1) * 100;
  const ctr2 = (sum(second, 'clicks') / i2) * 100;
  if (ctr1 === 0 || ctr2 > ctr1 * (1 - s.adFatigueCtrDropPct / 100)) return null;
  const last = days.at(-1)?.day ?? '';
  return {
    id: `${last}:creative_fatigue:${a.connectionId}:${a.adId}`,
    kind: 'creative_fatigue',
    severity: 'warning',
    platform: a.platform,
    connectionId: a.connectionId,
    campaignId: a.campaignId,
    campaignName: a.campaignName,
    adId: a.adId,
    adName: a.adName,
    day: last,
    metric: 'ctr',
    value: r2(ctr2),
    baseline: r2(ctr1),
    changePct: pct(ctr2, ctr1),
    currency: null,
    mock: a.mock,
  };
}

const SEVERITY_ORDER: Record<Severity, number> = { critical: 0, warning: 1, info: 2 };

export function monitor(
  campaigns: OpsCampaign[],
  ads: OpsAd[],
  s: OperationsSettings,
): OpsSignal[] {
  const out: OpsSignal[] = [];
  for (const c of campaigns) {
    out.push(...detectAnomalies(c, s));
    const d = detectDeterioration(c, s);
    if (d) out.push(d);
  }
  for (const a of ads) {
    const f = detectAdFatigue(a, s);
    if (f) out.push(f);
  }
  return out.sort(
    (x, y) =>
      SEVERITY_ORDER[x.severity] - SEVERITY_ORDER[y.severity] ||
      x.kind.localeCompare(y.kind) ||
      x.id.localeCompare(y.id),
  );
}

// ---- daily action plan -------------------------------------------------------------------------
export const PLAN_ACTIONS = [
  'stop_emergency_review',
  'check_spend_spike',
  'check_tracking',
  'review_cost',
  'review_ctr',
  'confirm_paused',
  'review_trend',
  'rotate_creative',
  'review_approvals',
  'review_recommendations',
  'judge_decisions',
] as const;
export type PlanAction = (typeof PLAN_ACTIONS)[number];

export interface PlanItem {
  /** 1 = today, first; 2 = today; 3 = this week. */
  priority: 1 | 2 | 3;
  action: PlanAction;
  /** Signals this item answers. */
  signalIds: string[];
  /** Subject, when the item concerns one campaign or ad. */
  platform: AdPlatform | null;
  connectionId: string | null;
  campaignId: string | null;
  campaignName: string | null;
  adId: string | null;
  adName: string | null;
  /** Count for aggregate items (pending approvals, open recommendations, due decisions). */
  count: number | null;
  /**
   * What carrying it out involves: a platform change through an approval, or a review only.
   * Nothing in a plan executes by itself.
   */
  requires: 'approval' | 'review';
  /** The section of the product where the item is handled. */
  link: string;
  /**
   * How sure the signals are: critical or repeated signals are high, a single warning medium,
   * anything weaker low. Aggregate items count open work and are high.
   */
  confidence: 'high' | 'medium' | 'low';
  /** What handling the item is meant to change, with the money at stake when measured. */
  impact: ExpectedImpact;
  /** What can go wrong if the obvious fix is applied. */
  risks: RiskCode[];
}

export interface PlanContext {
  emergencyStop: boolean;
  pendingApprovals: number;
  openRecommendations: number;
  decisionsDue: number;
}

const ACTION_FOR: Record<
  SignalKind,
  { action: PlanAction; requires: PlanItem['requires']; impact: ImpactKind; risks: RiskCode[] }
> = {
  spend_spike: {
    action: 'check_spend_spike',
    requires: 'approval',
    impact: 'protect_budget',
    risks: ['volume_loss', 'tracking_fault'],
  },
  results_drop: {
    action: 'check_tracking',
    requires: 'review',
    impact: 'reduce_waste',
    risks: ['tracking_fault'],
  },
  cost_spike: {
    action: 'review_cost',
    requires: 'review',
    impact: 'reduce_waste',
    risks: ['learning_reset'],
  },
  ctr_drop: { action: 'review_ctr', requires: 'review', impact: 'improve_quality', risks: [] },
  delivery_stopped: {
    action: 'confirm_paused',
    requires: 'review',
    impact: 'restore_delivery',
    risks: ['tracking_fault'],
  },
  deterioration: {
    action: 'review_trend',
    requires: 'approval',
    impact: 'reduce_waste',
    risks: ['volume_loss', 'learning_reset'],
  },
  creative_fatigue: {
    action: 'rotate_creative',
    requires: 'approval',
    impact: 'improve_quality',
    risks: ['unproven_variant', 'learning_reset'],
  },
};

function signalConfidence(group: OpsSignal[]): PlanItem['confidence'] {
  if (group.some((g) => g.severity === 'critical') || group.length > 1) return 'high';
  return group.some((g) => g.severity === 'warning') ? 'medium' : 'low';
}
/** Money at stake: the spend above baseline for spend signals. Other signals give no amount. */
function signalExposure(group: OpsSignal[]): number | null {
  let total = 0;
  for (const g of group)
    if (g.metric === 'spend' && g.value !== null && g.baseline !== null && g.value > g.baseline)
      total += g.value - g.baseline;
  return total > 0 ? total : null;
}

/** Orders signals and open work into today's plan (deterministic). */
export function buildActionPlan(signals: OpsSignal[], ctx: PlanContext): PlanItem[] {
  const items: PlanItem[] = [];
  const none = {
    platform: null,
    connectionId: null,
    campaignId: null,
    campaignName: null,
    adId: null,
    adName: null,
  };
  if (ctx.emergencyStop)
    items.push({
      priority: 1,
      action: 'stop_emergency_review',
      signalIds: [],
      ...none,
      count: null,
      requires: 'review',
      link: 'spend-controls',
      confidence: 'high',
      impact: { kind: 'protect_budget', amount: null, currency: null },
      risks: ['volume_loss'],
    });
  // One item per subject and action; the most severe signal sets the priority.
  const grouped = new Map<string, OpsSignal[]>();
  for (const sg of signals) {
    const key = `${ACTION_FOR[sg.kind].action}:${sg.connectionId}:${sg.adId ?? sg.campaignId}`;
    grouped.set(key, [...(grouped.get(key) ?? []), sg]);
  }
  for (const group of grouped.values()) {
    const top = group[0] as OpsSignal;
    const worst = group.reduce(
      (w, g) => (SEVERITY_ORDER[g.severity] < SEVERITY_ORDER[w] ? g.severity : w),
      top.severity,
    );
    const map = ACTION_FOR[top.kind];
    items.push({
      priority: worst === 'critical' ? 1 : worst === 'warning' ? 2 : 3,
      action: map.action,
      signalIds: group.map((g) => g.id),
      platform: top.platform,
      connectionId: top.connectionId,
      campaignId: top.campaignId,
      campaignName: top.campaignName,
      adId: top.adId,
      adName: top.adName,
      count: null,
      requires: map.requires,
      link: top.adId ? 'creatives' : 'media-buying',
      confidence: signalConfidence(group),
      impact: {
        kind: map.impact,
        amount: impactAmount(signalExposure(group), top.currency),
        currency: top.currency,
      },
      risks: [
        ...map.risks,
        ...(signalConfidence(group) === 'low' ? (['small_sample'] as const) : []),
        ...(top.mock ? (['synthetic_data'] as const) : []),
      ],
    });
  }
  const agg = (action: PlanAction, count: number, link: string, priority: 2 | 3) => {
    if (count > 0)
      items.push({
        priority,
        action,
        signalIds: [],
        ...none,
        count,
        requires: 'review',
        link,
        confidence: 'high',
        impact: { kind: 'learn', amount: null, currency: null },
        risks: [],
      });
  };
  agg('review_approvals', ctx.pendingApprovals, 'approvals', 2);
  agg('review_recommendations', ctx.openRecommendations, 'optimization', 3);
  agg('judge_decisions', ctx.decisionsDue, 'intelligence', 3);
  return items.sort(
    (a, b) =>
      a.priority - b.priority ||
      PLAN_ACTIONS.indexOf(a.action) - PLAN_ACTIONS.indexOf(b.action) ||
      (a.campaignName ?? '').localeCompare(b.campaignName ?? '') ||
      (a.adId ?? '').localeCompare(b.adId ?? ''),
  );
}

export interface ActionPlanView {
  id: string;
  day: string;
  trigger: 'schedule' | 'manual';
  mock: boolean;
  signals: OpsSignal[];
  items: PlanItem[];
  createdAt: string;
}
export interface ActionPlanSummary {
  id: string;
  day: string;
  trigger: 'schedule' | 'manual';
  mock: boolean;
  critical: number;
  items: number;
  createdAt: string;
}

export const isAdPlatform = (p: string): p is AdPlatform =>
  (AD_PLATFORMS as readonly string[]).includes(p);
