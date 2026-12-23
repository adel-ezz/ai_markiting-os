import { z } from 'zod';
import { explainIntelAction, type Explanation } from './explain.js';
import { AD_PLATFORMS } from './ads.js';
import { addTotals, computeKpis, type MetricTotals } from './analytics.js';
import { funnelRates, type FunnelCounts } from './crm.js';
import {
  efficiencyKpi,
  type AudienceRow,
  type FatigueSignal,
  type MediaBuyingTargets,
} from './media-buying.js';
import { KPIS, OBJECTIVES, type KpiId, type Objective } from './objectives.js';
import type { Confidence } from './optimization.js';

/**
 * Media buying intelligence (Phase 21, ADR-0034).
 *
 * - An editable expertise base: the founder's principles, rules of thumb, warnings and benchmarks,
 *   tagged by platform, objective, industry and decision category, with a revision history.
 * - A decision journal: every budget, audience, creative, platform or objective decision with the
 *   KPI it should move, a measured baseline and an automatically judged outcome.
 * - Learning: each decision category's success rate (from judged outcomes) scales how strongly
 *   similar recommendations are ranked, and is shown with them.
 * - Explainable recommendations: every recommendation lists the measured factors behind it, their
 *   source (ad platform, CRM, target, expertise, history) and the expertise entries that apply.
 *   Campaigns are compared on profit, CRM ROAS, CAC or cost per qualified lead whenever CRM data
 *   allows, and on cost per lead only as a last resort.
 *
 * Everything here is pure and deterministic, so a stored report can be re-derived and audited.
 */

const KPI_IDS = Object.keys(KPIS) as [KpiId, ...KpiId[]];
export const INTEL_CATEGORIES = [
  'budget',
  'audience',
  'creative',
  'platform',
  'objective',
  'lead_quality',
] as const;
export type IntelCategory = (typeof INTEL_CATEGORIES)[number];

// ---- expertise base ----------------------------------------------------------------------------
export const EXPERTISE_KINDS = ['principle', 'rule_of_thumb', 'warning', 'benchmark'] as const;
export type ExpertiseKind = (typeof EXPERTISE_KINDS)[number];

const tagList = <T extends z.ZodType>(item: T, max: number) => z.array(item).max(max).default([]);
export const expertiseTagsSchema = z.strictObject({
  platforms: tagList(z.enum(AD_PLATFORMS), AD_PLATFORMS.length),
  objectives: tagList(z.enum(OBJECTIVES), OBJECTIVES.length),
  industries: tagList(z.string().trim().min(2).max(60), 10),
  categories: tagList(z.enum(INTEL_CATEGORIES), INTEL_CATEGORIES.length),
});
export type ExpertiseTags = z.infer<typeof expertiseTagsSchema>;

export const expertiseBenchmarkSchema = z
  .strictObject({
    kpi: z.enum(KPI_IDS),
    /** At or better than `good` is good; at or worse than `poor` is poor (KPI direction aware). */
    good: z.number().min(0).max(1e9),
    poor: z.number().min(0).max(1e9),
  })
  .refine((b) => b.good !== b.poor, { error: 'good and poor must differ', path: ['poor'] })
  .refine((b) => (KPIS[b.kpi].better === 'lower' ? b.good < b.poor : b.good > b.poor), {
    error: 'good must be on the better side of poor for this KPI',
    path: ['good'],
  });
export type ExpertiseBenchmark = z.infer<typeof expertiseBenchmarkSchema>;

export const expertiseInputSchema = z
  .strictObject({
    kind: z.enum(EXPERTISE_KINDS),
    title: z.string().trim().min(3).max(160),
    body: z.string().trim().min(10).max(4000),
    tags: expertiseTagsSchema.default({
      platforms: [],
      objectives: [],
      industries: [],
      categories: [],
    }),
    benchmark: expertiseBenchmarkSchema.optional(),
    enabled: z.boolean().default(true),
  })
  .refine((e) => (e.kind === 'benchmark') === (e.benchmark !== undefined), {
    error: 'A benchmark entry needs a benchmark, and only benchmark entries have one.',
    path: ['benchmark'],
  });
export type ExpertiseInput = z.infer<typeof expertiseInputSchema>;
export const expertiseUpdateSchema = z.strictObject({
  version: z.number().int().min(1),
  entry: expertiseInputSchema,
});
export const expertiseImportSchema = z.strictObject({
  entries: z.array(expertiseInputSchema).min(1).max(200),
});
export interface ExpertiseView extends ExpertiseInput {
  id: string;
  version: number;
  source: 'manual' | 'import' | 'starter';
  /** Judged decisions that cited this entry. */
  track: { success: number; failure: number; inconclusive: number };
  createdAt: string;
  updatedAt: string;
}
export interface ExpertiseRevisionView {
  version: number;
  entry: ExpertiseInput;
  changedBy: string | null;
  changedAt: string;
}

/** Conservative starting points, clearly labelled as such, for the founder to edit or delete. */
export const STARTER_EXPERTISE: readonly ExpertiseInput[] = [
  {
    kind: 'principle',
    title: 'Judge lead campaigns by qualified leads and sales, not cost per lead',
    body: 'A cheap lead that never qualifies costs more than an expensive lead that buys. Compare campaigns on cost per qualified lead, cost per sale and revenue once the CRM has enough outcomes.',
    tags: {
      platforms: [],
      objectives: ['lead_generation'],
      industries: [],
      categories: ['budget', 'lead_quality'],
    },
    enabled: true,
  },
  {
    kind: 'rule_of_thumb',
    title: 'Move budget in steps of 20% or less',
    body: 'Large budget jumps reset delivery learning on most platforms. Shift at most about a fifth of a campaign budget at a time and wait several days before the next change.',
    tags: { platforms: [], objectives: [], industries: [], categories: ['budget', 'platform'] },
    enabled: true,
  },
  {
    kind: 'warning',
    title: 'Do not judge awareness or reach campaigns by leads',
    body: 'Awareness, reach and video campaigns are bought for attention. Judge them by CPM, reach, frequency and view rates; their leads are a by-product.',
    tags: {
      platforms: [],
      objectives: ['awareness', 'reach', 'video_views'],
      industries: [],
      categories: ['objective'],
    },
    enabled: true,
  },
  {
    kind: 'rule_of_thumb',
    title: 'Refresh creatives when CTR falls while frequency rises',
    body: 'A falling click-through rate with rising frequency usually means the audience has seen the ad too often. Rotate new creatives or widen the audience before cutting budget.',
    tags: { platforms: [], objectives: [], industries: [], categories: ['creative'] },
    enabled: true,
  },
];

/** Entries that apply to a recommendation (empty tag lists match everything). */
export function expertiseMatches(
  e: Pick<ExpertiseInput, 'tags' | 'enabled'>,
  ctx: {
    category: IntelCategory;
    platform: string | null;
    objective: Objective | null;
    industry: string | null;
  },
): boolean {
  const t = e.tags;
  if (!e.enabled) return false;
  if (t.categories.length && !t.categories.includes(ctx.category)) return false;
  if (t.platforms.length && !(t.platforms as readonly string[]).includes(ctx.platform ?? ''))
    return false;
  if (t.objectives.length && (!ctx.objective || !t.objectives.includes(ctx.objective)))
    return false;
  if (t.industries.length) {
    const ind = (ctx.industry ?? '').toLowerCase();
    if (!ind || !t.industries.some((i) => ind.includes(i.toLowerCase()))) return false;
  }
  return true;
}

/** Where a value sits against a benchmark entry. */
export function benchmarkVerdict(
  b: ExpertiseBenchmark,
  value: number,
): 'good' | 'average' | 'poor' {
  const lower = KPIS[b.kpi].better === 'lower';
  if (lower ? value <= b.good : value >= b.good) return 'good';
  if (lower ? value >= b.poor : value <= b.poor) return 'poor';
  return 'average';
}

// ---- decision journal --------------------------------------------------------------------------
export const DECISION_OUTCOMES = ['pending', 'success', 'failure', 'inconclusive'] as const;
export type DecisionOutcome = (typeof DECISION_OUTCOMES)[number];

export const decisionCreateSchema = z.strictObject({
  category: z.enum(INTEL_CATEGORIES),
  /** Free-form action label, for example "shift_budget" or "new hook". */
  action: z
    .string()
    .trim()
    .regex(/^[a-z][a-z0-9_]{1,40}$/, 'snake_case action'),
  title: z.string().trim().min(3).max(200),
  rationale: z.string().trim().min(5).max(4000),
  platform: z.enum(AD_PLATFORMS).optional(),
  campaignId: z.string().trim().min(1).max(120).optional(),
  campaignName: z.string().trim().max(200).optional(),
  /** The KPI the decision should move, and which way. */
  kpi: z.enum(KPI_IDS),
  expected: z.enum(['up', 'down']),
  reviewAfterDays: z.number().int().min(3).max(60).default(7),
  /** Report and recommendation this decision came from, if any. */
  reportId: z.uuid().optional(),
  recommendationKey: z.string().max(300).optional(),
  expertiseIds: z.array(z.uuid()).max(10).default([]),
});
export type DecisionCreate = z.infer<typeof decisionCreateSchema>;
export const decisionOutcomeSchema = z.strictObject({
  outcome: z.enum(['success', 'failure', 'inconclusive']),
  note: z.string().trim().min(3).max(2000),
});
export interface DecisionView extends Omit<DecisionCreate, 'expertiseIds'> {
  id: string;
  expertiseIds: string[];
  decidedBy: string | null;
  decidedAt: string;
  reviewAt: string;
  baseline: number | null;
  after: number | null;
  changePct: number | null;
  outcome: DecisionOutcome;
  /** "auto" when judged from measured data, "manual" when a person set it. */
  judgedBy: 'auto' | 'manual' | null;
  outcomeNote: string;
  mock: boolean;
}

/**
 * Judges a decision from the KPI before and after. A move of at least `minChangePct` the expected
 * way is a success, the same move the other way a failure, anything smaller is inconclusive.
 */
export function judgeOutcome(
  expected: 'up' | 'down',
  baseline: number | null,
  after: number | null,
  minChangePct = 5,
): { outcome: Exclude<DecisionOutcome, 'pending'>; changePct: number | null } {
  if (baseline === null || after === null || baseline === 0)
    return { outcome: 'inconclusive', changePct: null };
  const changePct = Math.round(((after - baseline) / Math.abs(baseline)) * 10000) / 100;
  const signed = expected === 'up' ? changePct : -changePct;
  if (signed >= minChangePct) return { outcome: 'success', changePct };
  if (signed <= -minChangePct) return { outcome: 'failure', changePct };
  return { outcome: 'inconclusive', changePct };
}

// ---- learning ---------------------------------------------------------------------------------
export interface ReliabilityStat {
  success: number;
  failure: number;
  inconclusive: number;
}
/** `${category}:${action}` → judged outcomes. */
export type ReliabilityMap = Record<string, ReliabilityStat>;

/** Laplace-smoothed success rate: 0.5 with no history, moving towards the observed rate. */
export function successRate(s: ReliabilityStat): number {
  return (s.success + 1) / (s.success + s.failure + 2);
}

export function reliabilityOf(
  decisions: readonly { category: string; action: string; outcome: DecisionOutcome }[],
): ReliabilityMap {
  const out: ReliabilityMap = {};
  for (const d of decisions) {
    if (d.outcome === 'pending') continue;
    const k = `${d.category}:${d.action}`;
    const s = (out[k] ??= { success: 0, failure: 0, inconclusive: 0 });
    s[d.outcome]++;
  }
  return out;
}

// ---- founder feedback on recommendations (Phase 23) -------------------------------------------
export const FEEDBACK_VERDICTS = ['agree', 'partly', 'disagree'] as const;
export type FeedbackVerdict = (typeof FEEDBACK_VERDICTS)[number];
export const recommendationFeedbackInputSchema = z.strictObject({
  recommendationKey: z.string().trim().min(1).max(300),
  verdict: z.enum(FEEDBACK_VERDICTS),
  /** What should have been recommended instead, when the founder disagrees. */
  correctedAction: z.string().trim().max(300).optional(),
  /** Required: the reasoning is what makes the correction reusable. */
  reasoning: z.string().trim().min(10).max(2000),
});
export type RecommendationFeedbackInput = z.infer<typeof recommendationFeedbackInputSchema>;
export interface RecommendationFeedbackView {
  id: string;
  reportId: string;
  recommendationKey: string;
  category: string;
  action: string;
  verdict: FeedbackVerdict;
  correctedAction: string;
  reasoning: string;
  /** 1, 2, … per recommendation key: every correction is kept; the latest counts. */
  version: number;
  createdBy: string | null;
  createdAt: string;
}
/**
 * The founder's latest verdict per recommendation counts in the track record next to measured
 * outcomes: agree as a success, disagree as a failure, partly as inconclusive.
 */
export function feedbackAsOutcomes(
  latest: readonly { category: string; action: string; verdict: FeedbackVerdict }[],
): { category: string; action: string; outcome: DecisionOutcome }[] {
  const map: Record<FeedbackVerdict, DecisionOutcome> = {
    agree: 'success',
    disagree: 'failure',
    partly: 'inconclusive',
  };
  return latest.map((f) => ({ category: f.category, action: f.action, outcome: map[f.verdict] }));
}

export interface AccuracyMonth {
  month: string;
  decisions: { success: number; failure: number; inconclusive: number };
  feedback: { agree: number; partly: number; disagree: number };
  /** Successful share of decisions judged success or failure (%), null without any. */
  successRate: number | null;
  /** Agreeing share of feedback (%), null without any. */
  agreementRate: number | null;
}
export function accuracyRates(
  m: Omit<AccuracyMonth, 'successRate' | 'agreementRate'>,
): AccuracyMonth {
  const judged = m.decisions.success + m.decisions.failure;
  const fb = m.feedback.agree + m.feedback.partly + m.feedback.disagree;
  return {
    ...m,
    successRate: judged ? Math.round((100 * m.decisions.success) / judged) : null,
    agreementRate: fb ? Math.round((100 * m.feedback.agree) / fb) : null,
  };
}

// ---- economics ---------------------------------------------------------------------------------
export interface CampaignEconomics {
  spend: number;
  leads: number;
  qualified: number | null;
  attended: number | null;
  won: number | null;
  revenue: number | null;
  costPerLead: number | null;
  costPerQualified: number | null;
  costPerAttendance: number | null;
  cac: number | null;
  roas: number | null;
  leadQualityRate: number | null;
  grossProfit: number | null;
  /** Gross profit on ad spend: (revenue × margin − spend) / spend. */
  poas: number | null;
}

const r2 = (v: number) => Math.round(v * 100) / 100;
const div = (a: number, b: number) => (b > 0 ? r2(a / b) : null);

/** CRM outcomes take precedence; platform-reported revenue is used only without CRM data. */
export function economics(
  totals: MetricTotals,
  crm: FunnelCounts | null,
  grossMarginPct: number | null,
): CampaignEconomics {
  const spend = totals.spendMicros / 1e6;
  const hasCrm = !!crm && crm.leads > 0;
  const leads = hasCrm ? crm.leads : totals.leads;
  const revenue = hasCrm
    ? crm.wonValueMicros > 0
      ? crm.wonValueMicros / 1e6
      : null
    : totals.revenueMicros > 0
      ? totals.revenueMicros / 1e6
      : null;
  const rates = hasCrm ? funnelRates(crm, totals.spendMicros) : null;
  const grossProfit =
    revenue !== null && grossMarginPct !== null
      ? r2(revenue * (grossMarginPct / 100) - spend)
      : null;
  return {
    spend: r2(spend),
    leads,
    qualified: hasCrm ? crm.qualified : null,
    attended: hasCrm ? crm.attended : null,
    won: hasCrm ? crm.won : null,
    revenue: revenue === null ? null : r2(revenue),
    costPerLead: div(spend, leads),
    costPerQualified: hasCrm ? div(spend, crm.qualified) : null,
    costPerAttendance: hasCrm ? div(spend, crm.attended) : null,
    cac: hasCrm ? div(spend, crm.won) : div(spend, totals.purchases),
    roas: revenue === null ? null : div(revenue, spend),
    leadQualityRate: rates?.leadQualityRate ?? null,
    grossProfit,
    poas: grossProfit === null ? null : div(grossProfit, spend),
  };
}

/** Comparison metrics, best evidence first. */
export const VALUE_METRICS = ['poas', 'roas', 'cac', 'costPerQualified', 'platform'] as const;
export type ValueMetric = (typeof VALUE_METRICS)[number];
const HIGHER_BETTER: Record<Exclude<ValueMetric, 'platform'>, boolean> = {
  poas: true,
  roas: true,
  cac: false,
  costPerQualified: false,
};

// ---- recommendations ---------------------------------------------------------------------------
export interface IntelCampaign {
  platform: string;
  campaignId: string;
  campaignName: string;
  objective: Objective | null;
  currency: string;
  mock: boolean;
  dailyBudgetMicros: number | null;
  totals: MetricTotals;
  crm: FunnelCounts | null;
  fatigue: FatigueSignal | null;
  audiences: AudienceRow[];
}
export interface IntelExpertise {
  id: string;
  kind: ExpertiseKind;
  title: string;
  tags: ExpertiseTags;
  benchmark?: ExpertiseBenchmark | undefined;
  enabled: boolean;
}
export interface IntelInput {
  campaigns: readonly IntelCampaign[];
  targets: MediaBuyingTargets;
  grossMarginPct: number | null;
  industry: string | null;
  expertise: readonly IntelExpertise[];
  reliability: ReliabilityMap;
}

export type FactorSource = 'ad_platform' | 'crm' | 'target' | 'expertise' | 'history';
export interface IntelFactor {
  /** i18n key under `intel.factors`. */
  id: string;
  /** Which campaign the value belongs to, when the recommendation compares two. */
  subject: 'self' | 'counterpart' | 'group';
  value: number | null;
  unit: 'money' | 'pct' | 'ratio' | 'count';
  benchmark: number | null;
  effect: 'supports' | 'against' | 'context';
  source: FactorSource;
}
export interface IntelRef {
  platform: string;
  campaignId: string;
  campaignName: string;
}
export interface IntelRecommendation {
  /** Stable for the same situation: lets a decision cite it and repeated runs be compared. */
  key: string;
  category: IntelCategory;
  action: string;
  subject: IntelRef | null;
  counterpart: IntelRef | null;
  objective: Objective | null;
  currency: string | null;
  /** Suggested share of the donor's budget to move, for budget and platform shifts. */
  shiftPct: number | null;
  /** Metric the comparison used (explains why CPL alone was not the judge). */
  metric: ValueMetric | KpiId | null;
  score: number;
  confidence: Confidence;
  mock: boolean;
  factors: IntelFactor[];
  expertise: { id: string; title: string; kind: ExpertiseKind }[];
  history: (ReliabilityStat & { successRate: number }) | null;
  /** Expected impact and risks; added when a report is read (see explain.ts). */
  explanation?: Explanation;
  /** The founder's latest verdict on this recommendation, when given (Phase 23). */
  feedback?: RecommendationFeedbackView;
}

/** Adds the expected impact and risks to a recommendation (idempotent). */
export function withIntelExplanation(r: IntelRecommendation): IntelRecommendation {
  return {
    ...r,
    explanation: explainIntelAction({
      action: r.action,
      confidence: r.confidence,
      mock: r.mock,
      currency: r.currency,
      usesCrm: r.factors.some((f) => f.source === 'crm'),
    }),
  };
}

const CONVERSION_OBJECTIVES: readonly Objective[] = [
  'lead_generation',
  'sales',
  'retargeting',
  'app_installs',
];
const ATTENTION_OBJECTIVES: readonly Objective[] = ['traffic', 'engagement', 'video_views'];
const ref = (c: IntelCampaign): IntelRef => ({
  platform: c.platform,
  campaignId: c.campaignId,
  campaignName: c.campaignName,
});
const results = (c: {
  objective: Objective | null;
  totals: MetricTotals;
  crm: FunnelCounts | null;
}) => Math.max(c.crm?.leads ?? 0, c.totals.leads + c.totals.purchases + c.totals.installs);

function sampleConfidence(
  minResults: number,
  minConversions: number,
  spend: number,
  minSpend: number,
): Confidence {
  const n = minResults / Math.max(1, minConversions);
  const s = spend / Math.max(1, minSpend);
  if (n >= 5 && s >= 3) return 'high';
  if (n >= 2 && s >= 1.5) return 'medium';
  return 'low';
}
const CONF_WEIGHT: Record<Confidence, number> = { low: 0.5, medium: 0.75, high: 1 };

interface Valued {
  c: IntelCampaign;
  e: CampaignEconomics;
}
/** The best metric at least two campaigns share, and each campaign's value for it. */
function pickMetric(list: readonly Valued[]): {
  metric: ValueMetric;
  kpi: KpiId | null;
  higherBetter: boolean;
  values: Map<Valued, number>;
} | null {
  for (const m of VALUE_METRICS) {
    const values = new Map<Valued, number>();
    let kpi: KpiId | null = null;
    for (const v of list) {
      let x: number | null;
      if (m === 'platform') {
        const k = efficiencyKpi(v.c.objective, v.c.totals);
        if (kpi && k !== kpi) continue;
        kpi = k;
        x = computeKpis(v.c.totals, v.c.objective)[k];
      } else x = v.e[m];
      // POAS may be negative (a loss); every other metric must be positive to be compared.
      if (x !== null && (m === 'poas' || x > 0)) values.set(v, x);
    }
    if (values.size >= 2) {
      const higherBetter =
        m === 'platform' ? KPIS[kpi ?? 'cpc'].better === 'higher' : HIGHER_BETTER[m];
      return { metric: m, kpi, higherBetter, values };
    }
  }
  return null;
}

const METRIC_UNIT: Record<ValueMetric, IntelFactor['unit']> = {
  poas: 'ratio',
  roas: 'ratio',
  cac: 'money',
  costPerQualified: 'money',
  platform: 'money',
};

/** Builds explainable recommendations from measured performance. Pure and deterministic. */
export function buildRecommendations(input: IntelInput): IntelRecommendation[] {
  const { targets } = input;
  const eligible = (c: IntelCampaign) =>
    c.totals.spendMicros / 1e6 >= targets.minSpend && results(c) >= targets.minConversions;
  const out: IntelRecommendation[] = [];

  const finish = (
    r: Omit<IntelRecommendation, 'score' | 'expertise' | 'history' | 'factors'> & {
      factors: IntelFactor[];
      impact: number;
    },
  ) => {
    const { impact, ...rest } = r;
    const stat = input.reliability[`${r.category}:${r.action}`];
    const history = stat ? { ...stat, successRate: r2(successRate(stat)) } : null;
    const rel = stat ? successRate(stat) : 0.5;
    const factors = [...r.factors];
    if (history && history.success + history.failure > 0)
      factors.push({
        id: 'history_success_rate',
        subject: 'group',
        value: r2(history.successRate * 100),
        unit: 'pct',
        benchmark: null,
        effect: history.successRate >= 0.5 ? 'supports' : 'against',
        source: 'history',
      });
    const matched = input.expertise.filter((e) =>
      expertiseMatches(e, {
        category: r.category,
        platform: r.subject?.platform ?? null,
        objective: r.objective,
        industry: input.industry,
      }),
    );
    for (const b of matched)
      if (b.benchmark) {
        const f = factors.find((x) => x.id === b.benchmark?.kpi && x.subject === 'self');
        if (f && f.value !== null) {
          f.benchmark = b.benchmark.good;
          factors.push({
            id: `benchmark_${benchmarkVerdict(b.benchmark, f.value)}`,
            subject: 'self',
            value: f.value,
            unit: f.unit,
            benchmark: b.benchmark.good,
            effect: 'context',
            source: 'expertise',
          });
        }
      }
    const score = Math.min(
      100,
      Math.round(100 * Math.min(1, impact) * CONF_WEIGHT[r.confidence] * (0.75 + 0.5 * rel)),
    );
    out.push({
      ...rest,
      factors,
      score,
      history,
      expertise: matched
        .filter((e) => e.kind !== 'benchmark')
        .slice(0, 3)
        .map((e) => ({ id: e.id, title: e.title, kind: e.kind })),
    });
  };

  // Group conversion campaigns by objective and currency (never mix currencies or objectives).
  const groups = new Map<string, Valued[]>();
  for (const c of input.campaigns) {
    if (!c.objective || !CONVERSION_OBJECTIVES.includes(c.objective) || !eligible(c)) continue;
    const k = `${c.objective}|${c.currency}`;
    const list = groups.get(k) ?? [];
    list.push({ c, e: economics(c.totals, c.crm, input.grossMarginPct) });
    groups.set(k, list);
  }

  for (const list of groups.values()) {
    // 1. Budget: move money from the least to the most valuable campaign.
    const pick = pickMetric(list);
    if (pick) {
      const ranked = [...pick.values.entries()].sort((a, b) =>
        pick.higherBetter ? b[1] - a[1] : a[1] - b[1],
      );
      const best = ranked[0];
      const worst = ranked[ranked.length - 1];
      if (best && worst && best[0] !== worst[0]) {
        const gap = pick.higherBetter ? best[1] / worst[1] : worst[1] / best[1];
        // POAS can be negative; a sign flip is always a meaningful gap.
        if (gap >= 1.25 || (pick.metric === 'poas' && worst[1] <= 0 && best[1] > 0)) {
          const b = best[0];
          const w = worst[0];
          const id = pick.metric === 'platform' ? (pick.kpi ?? 'cpc') : pick.metric;
          finish({
            key: `shift_budget:${w.c.platform}:${w.c.campaignId}>${b.c.platform}:${b.c.campaignId}`,
            category: 'budget',
            action: 'shift_budget',
            subject: ref(w.c),
            counterpart: ref(b.c),
            objective: w.c.objective,
            currency: w.c.currency,
            shiftPct: targets.maxShiftPct,
            metric: pick.metric === 'platform' ? pick.kpi : pick.metric,
            confidence: sampleConfidence(
              Math.min(results(w.c), results(b.c)),
              targets.minConversions,
              Math.min(w.e.spend, b.e.spend),
              targets.minSpend,
            ),
            mock: w.c.mock || b.c.mock,
            impact: worst[1] <= 0 || !Number.isFinite(gap) ? 1 : (gap - 1) / 1.5,
            factors: [
              {
                id,
                subject: 'self',
                value: worst[1],
                unit: METRIC_UNIT[pick.metric],
                benchmark: null,
                effect: 'supports',
                source: pick.metric === 'platform' ? 'ad_platform' : 'crm',
              },
              {
                id,
                subject: 'counterpart',
                value: best[1],
                unit: METRIC_UNIT[pick.metric],
                benchmark: null,
                effect: 'supports',
                source: pick.metric === 'platform' ? 'ad_platform' : 'crm',
              },
              {
                id: 'cpl',
                subject: 'self',
                value: w.e.costPerLead,
                unit: 'money',
                benchmark: targets.targetCpl,
                effect: 'context',
                source: 'ad_platform',
              },
              {
                id: 'cpl',
                subject: 'counterpart',
                value: b.e.costPerLead,
                unit: 'money',
                benchmark: targets.targetCpl,
                effect: 'context',
                source: 'ad_platform',
              },
              ...(w.c.dailyBudgetMicros !== null
                ? [
                    {
                      id: 'daily_budget',
                      subject: 'self' as const,
                      value: r2(w.c.dailyBudgetMicros / 1e6),
                      unit: 'money' as const,
                      benchmark: null,
                      effect: 'context' as const,
                      source: 'ad_platform' as const,
                    },
                  ]
                : []),
            ],
          });
        }
      }
    }

    // 2. Lead quality: the cheapest leads in the group are clearly worse leads.
    const withCrm = list.filter((v) => v.e.leadQualityRate !== null && v.e.costPerLead !== null);
    if (withCrm.length >= 2) {
      const avgLqr = withCrm.reduce((s, v) => s + (v.e.leadQualityRate ?? 0), 0) / withCrm.length;
      const cheapest = [...withCrm].sort(
        (a, b) => (a.e.costPerLead ?? 0) - (b.e.costPerLead ?? 0),
      )[0];
      const lqr = cheapest?.e.leadQualityRate ?? null;
      if (cheapest && lqr !== null && avgLqr > 0 && lqr <= avgLqr * 0.7) {
        const others = withCrm.filter((v) => v !== cheapest);
        const groupCpq =
          others.reduce((s, v) => s + v.e.spend, 0) /
          Math.max(
            1,
            others.reduce((s, v) => s + (v.e.qualified ?? 0), 0),
          );
        finish({
          key: `fix_lead_quality:${cheapest.c.platform}:${cheapest.c.campaignId}`,
          category: 'lead_quality',
          action: 'fix_lead_quality',
          subject: ref(cheapest.c),
          counterpart: null,
          objective: cheapest.c.objective,
          currency: cheapest.c.currency,
          shiftPct: null,
          metric: 'lead_quality_rate',
          confidence: sampleConfidence(
            cheapest.c.crm?.leads ?? 0,
            targets.minConversions,
            cheapest.e.spend,
            targets.minSpend,
          ),
          mock: cheapest.c.mock,
          impact: (avgLqr - lqr) / avgLqr + 0.2,
          factors: [
            {
              id: 'cpl',
              subject: 'self',
              value: cheapest.e.costPerLead,
              unit: 'money',
              benchmark: null,
              effect: 'context',
              source: 'ad_platform',
            },
            {
              id: 'lead_quality_rate',
              subject: 'self',
              value: lqr,
              unit: 'pct',
              benchmark: r2(avgLqr),
              effect: 'supports',
              source: 'crm',
            },
            {
              id: 'cost_per_qualified',
              subject: 'self',
              value: cheapest.e.costPerQualified,
              unit: 'money',
              benchmark: r2(groupCpq),
              effect: (cheapest.e.costPerQualified ?? 0) > groupCpq ? 'supports' : 'against',
              source: 'crm',
            },
          ],
        });
      }
    }
  }

  // 3. Platforms: compare platforms on the same evidence (per objective and currency).
  const platformGroups = new Map<string, Map<string, IntelCampaign>>();
  for (const c of input.campaigns) {
    if (!c.objective || !CONVERSION_OBJECTIVES.includes(c.objective)) continue;
    const g =
      platformGroups.get(`${c.objective}|${c.currency}`) ?? new Map<string, IntelCampaign>();
    const cur = g.get(c.platform);
    g.set(
      c.platform,
      cur
        ? mergeCampaigns(cur, c)
        : { ...c, campaignId: '*', campaignName: c.platform, audiences: [], fatigue: null },
    );
    platformGroups.set(`${c.objective}|${c.currency}`, g);
  }
  for (const g of platformGroups.values()) {
    const list = [...g.values()]
      .filter(eligible)
      .map((c) => ({ c, e: economics(c.totals, c.crm, input.grossMarginPct) }));
    if (list.length < 2) continue;
    const pick = pickMetric(list);
    if (!pick) continue;
    const ranked = [...pick.values.entries()].sort((a, b) =>
      pick.higherBetter ? b[1] - a[1] : a[1] - b[1],
    );
    const best = ranked[0];
    const worst = ranked[ranked.length - 1];
    if (!best || !worst) continue;
    const gap = pick.higherBetter ? best[1] / worst[1] : worst[1] / best[1];
    if (!(gap >= 1.3)) continue;
    const id = pick.metric === 'platform' ? (pick.kpi ?? 'cpc') : pick.metric;
    finish({
      key: `shift_platform:${worst[0].c.platform}>${best[0].c.platform}:${worst[0].c.objective ?? ''}:${worst[0].c.currency}`,
      category: 'platform',
      action: 'shift_platform',
      subject: {
        platform: worst[0].c.platform,
        campaignId: '*',
        campaignName: worst[0].c.platform,
      },
      counterpart: {
        platform: best[0].c.platform,
        campaignId: '*',
        campaignName: best[0].c.platform,
      },
      objective: worst[0].c.objective,
      currency: worst[0].c.currency,
      shiftPct: Math.min(targets.maxShiftPct, 20),
      metric: pick.metric === 'platform' ? pick.kpi : pick.metric,
      confidence: sampleConfidence(
        Math.min(results(worst[0].c), results(best[0].c)),
        targets.minConversions,
        Math.min(worst[0].e.spend, best[0].e.spend),
        targets.minSpend,
      ),
      mock: worst[0].c.mock || best[0].c.mock,
      impact: (gap - 1) / 2,
      factors: [
        {
          id,
          subject: 'self',
          value: worst[1],
          unit: METRIC_UNIT[pick.metric],
          benchmark: null,
          effect: 'supports',
          source: pick.metric === 'platform' ? 'ad_platform' : 'crm',
        },
        {
          id,
          subject: 'counterpart',
          value: best[1],
          unit: METRIC_UNIT[pick.metric],
          benchmark: null,
          effect: 'supports',
          source: pick.metric === 'platform' ? 'ad_platform' : 'crm',
        },
        {
          id: 'spend',
          subject: 'self',
          value: worst[0].e.spend,
          unit: 'money',
          benchmark: null,
          effect: 'context',
          source: 'ad_platform',
        },
      ],
    });
  }

  for (const c of input.campaigns) {
    // 4. Objective: attention campaigns that already produce CRM leads should test a lead objective.
    if (
      c.objective &&
      ATTENTION_OBJECTIVES.includes(c.objective) &&
      (c.crm?.leads ?? 0) >= targets.minConversions
    ) {
      const e = economics(c.totals, c.crm, input.grossMarginPct);
      finish({
        key: `test_objective:${c.platform}:${c.campaignId}`,
        category: 'objective',
        action: 'test_objective',
        subject: ref(c),
        counterpart: null,
        objective: c.objective,
        currency: c.currency,
        shiftPct: null,
        metric: 'leads',
        confidence: sampleConfidence(
          c.crm?.leads ?? 0,
          targets.minConversions,
          e.spend,
          targets.minSpend,
        ),
        mock: c.mock,
        impact: 0.6,
        factors: [
          {
            id: 'crm_leads',
            subject: 'self',
            value: c.crm?.leads ?? 0,
            unit: 'count',
            benchmark: targets.minConversions,
            effect: 'supports',
            source: 'crm',
          },
          {
            id: 'cost_per_qualified',
            subject: 'self',
            value: e.costPerQualified,
            unit: 'money',
            benchmark: null,
            effect: 'context',
            source: 'crm',
          },
        ],
      });
    }

    // 5. Creative fatigue.
    if (c.fatigue && c.totals.spendMicros / 1e6 >= targets.minSpend) {
      const f = c.fatigue;
      finish({
        key: `refresh_creative:${c.platform}:${c.campaignId}`,
        category: 'creative',
        action: 'refresh_creative',
        subject: ref(c),
        counterpart: null,
        objective: c.objective,
        currency: c.currency,
        shiftPct: null,
        metric: 'ctr',
        confidence: f.frequencyHigh ? 'high' : 'medium',
        mock: c.mock,
        impact: f.ctrDropPct / 50 + (f.frequencyHigh ? 0.3 : 0),
        factors: [
          {
            id: 'ctr_drop',
            subject: 'self',
            value: f.ctrDropPct,
            unit: 'pct',
            benchmark: targets.fatigueCtrDropPct,
            effect: 'supports',
            source: 'ad_platform',
          },
          {
            id: 'frequency',
            subject: 'self',
            value: f.frequencySecond,
            unit: 'ratio',
            benchmark: targets.maxFrequency,
            effect: f.frequencyHigh ? 'supports' : 'context',
            source: 'ad_platform',
          },
        ],
      });
    }

    // 6. Audiences inside a campaign.
    for (const a of c.audiences) {
      if (a.verdict !== 'scale_candidate' && a.verdict !== 'underperformer') continue;
      const scale = a.verdict === 'scale_candidate';
      finish({
        key: `${scale ? 'scale' : 'trim'}_audience:${c.platform}:${c.campaignId}:${a.adSetId}`,
        category: 'audience',
        action: scale ? 'scale_audience' : 'trim_audience',
        subject: {
          platform: c.platform,
          campaignId: c.campaignId,
          campaignName: `${c.campaignName} › ${a.adSetName}`,
        },
        counterpart: null,
        objective: c.objective,
        currency: c.currency,
        shiftPct: null,
        metric: a.kpi,
        confidence: 'medium',
        mock: c.mock,
        impact: Math.abs((a.efficiencyIndex ?? 1) - 1),
        factors: [
          {
            id: 'efficiency_index',
            subject: 'self',
            value: a.efficiencyIndex,
            unit: 'ratio',
            benchmark: 1,
            effect: 'supports',
            source: 'ad_platform',
          },
          {
            id: 'spend_share',
            subject: 'self',
            value: r2(a.spendShare * 100),
            unit: 'pct',
            benchmark: null,
            effect: 'context',
            source: 'ad_platform',
          },
          {
            id: 'result_share',
            subject: 'self',
            value: r2(a.resultShare * 100),
            unit: 'pct',
            benchmark: null,
            effect: 'context',
            source: 'ad_platform',
          },
        ],
      });
    }
  }
  return out.sort((a, b) => b.score - a.score || a.key.localeCompare(b.key));
}

function mergeCampaigns(a: IntelCampaign, b: IntelCampaign): IntelCampaign {
  const t = addTotals(a.totals, b.totals);
  const ac = a.crm;
  const bc = b.crm;
  let crm: FunnelCounts | null = ac ?? bc;
  if (ac && bc) {
    const sum = { ...ac };
    for (const k of Object.keys(sum) as (keyof FunnelCounts)[]) sum[k] = ac[k] + bc[k];
    crm = sum;
  }
  return { ...a, totals: t, crm, mock: a.mock || b.mock };
}

// ---- reports -----------------------------------------------------------------------------------
export const intelRunSchema = z.strictObject({
  days: z.union([z.literal(7), z.literal(14), z.literal(30), z.literal(90)]).default(30),
});
export interface IntelReportView {
  id: string;
  range: { from: string; to: string };
  createdAt: string;
  createdBy: string | null;
  mock: boolean;
  /** 'historical_import' = replay of an uploaded past-performance file (Phase 23). */
  source: 'live' | 'historical_import';
  label: string;
  campaigns: number;
  /** Economics per analysed conversion campaign (CRM-first). */
  economics: (IntelRef & { objective: Objective | null; currency: string; e: CampaignEconomics })[];
  recommendations: IntelRecommendation[];
}
export interface IntelReportSummary {
  id: string;
  range: { from: string; to: string };
  createdAt: string;
  recommendations: number;
  mock: boolean;
  source: 'live' | 'historical_import';
  label: string;
}
export const intelSettingsSchema = z.strictObject({
  /** Gross margin on revenue, in percent, used for profit and POAS. Null = unknown. */
  grossMarginPct: z.number().min(1).max(100).nullable(),
});
export type IntelSettings = z.infer<typeof intelSettingsSchema>;

/**
 * Default decision draft for a recommendation: the KPI the decision is judged on must be one the
 * ad platforms report (decisions are measured from stored insights), so CRM-only comparison
 * metrics fall back to the platform KPI closest to them. The person can change every field.
 */
export function decisionDraftFor(r: IntelRecommendation): {
  category: IntelCategory;
  action: string;
  kpi: KpiId;
  expected: 'up' | 'down';
} {
  const m = r.metric;
  let kpi: KpiId;
  // poas, roas and cac are CRM-based here; platform ROAS/CPA are only reliable for sales.
  if (m === 'poas' || m === 'roas') kpi = r.objective === 'sales' ? 'roas' : 'cpl';
  else if (m === 'cac') kpi = r.objective === 'sales' ? 'cpa' : 'cpl';
  else if (m && m in KPIS) kpi = m as KpiId;
  else if (r.category === 'creative') kpi = 'ctr';
  else kpi = r.objective === 'sales' ? 'cpa' : 'cpl';
  return {
    category: r.category,
    action: r.action,
    kpi,
    expected: KPIS[kpi].better === 'lower' ? 'down' : 'up',
  };
}

/**
 * Converts a Phase 16 expertise note (situation → signals → action → rationale, ADR-0029) into an
 * expertise-base entry, so notes written for the AI advisor also inform recommendations. Returns
 * null when the note cannot form a valid entry.
 */
export function expertiseFromNote(
  name: string,
  data: Record<string, unknown>,
): ExpertiseInput | null {
  const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
  const list = (v: unknown) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []);
  const body = [
    str(data.situation) && `Situation: ${str(data.situation)}`,
    list(data.signals).length > 0 && `Signals: ${list(data.signals).join(', ')}`,
    str(data.action) && `Action: ${str(data.action)}`,
    str(data.rationale) && `Rationale: ${str(data.rationale)}`,
  ]
    .filter(Boolean)
    .join('\n')
    .slice(0, 4000);
  const parsed = expertiseInputSchema.safeParse({
    kind: 'rule_of_thumb',
    title: name.trim().slice(0, 160),
    body,
    tags: {
      platforms: list(data.platforms).filter((p) =>
        (AD_PLATFORMS as readonly string[]).includes(p),
      ),
      objectives: list(data.objectives).filter((o) =>
        (OBJECTIVES as readonly string[]).includes(o),
      ),
      industries: [],
      categories: [],
    },
  });
  return parsed.success ? parsed.data : null;
}
