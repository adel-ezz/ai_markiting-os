import { z } from 'zod';
import type { Explanation } from './explain.js';
import { computeKpis, type MetricTotals } from './analytics.js';
import { KPIS, OBJECTIVES, type KpiId, type Objective } from './objectives.js';

/**
 * Continuous learning & optimisation (Phase 11, ADR-0021).
 *
 * The decision engine is deliberately rule-based: the founder's media-buying expertise is captured
 * as explicit playbook rules (condition → action, with a written rationale), evaluated against
 * measured performance. Every recommendation carries its evidence, so it can be explained,
 * disputed and fed back ("useful / not useful", observed outcome) to tune the rules.
 */
export const RULE_ACTIONS = [
  'pause',
  'decrease_budget',
  'increase_budget',
  'refresh_creative',
  'review',
] as const;
export type RuleAction = (typeof RULE_ACTIONS)[number];
/** Actions that can only lower spend. Only these may ever be applied without a human approval. */
export const SPEND_REDUCING_ACTIONS: readonly RuleAction[] = ['pause', 'decrease_budget'];

const KPI_IDS = Object.keys(KPIS) as [KpiId, ...KpiId[]];

export const playbookRuleSchema = z
  .strictObject({
    name: z.string().trim().min(3).max(120),
    /** Restrict to one objective; omitted = any objective. */
    objective: z.enum(OBJECTIVES).optional(),
    kpi: z.enum(KPI_IDS),
    /** `absolute`: compare the KPI value; `change_pct`: compare % change vs the previous period. */
    mode: z.enum(['absolute', 'change_pct']),
    operator: z.enum(['gt', 'lt']),
    threshold: z.number().min(-1e9).max(1e9),
    /** Minimum spend (major units) in the period before the rule may fire (sample-size guard). */
    minSpend: z.number().min(0).max(1e9).default(0),
    action: z.enum(RULE_ACTIONS),
    /** Budget change in percent for budget actions. */
    actionPercent: z.number().int().min(5).max(50).optional(),
    /** The expert's reasoning, shown with every recommendation this rule produces. */
    rationale: z.string().trim().min(10).max(2000),
    enabled: z.boolean().default(true),
  })
  .refine(
    (r) =>
      !(r.action === 'increase_budget' || r.action === 'decrease_budget') ||
      r.actionPercent !== undefined,
    { error: 'Budget actions need actionPercent.', path: ['actionPercent'] },
  );
export type PlaybookRuleInput = z.infer<typeof playbookRuleSchema>;
export const playbookRuleUpdateSchema = z.strictObject({
  version: z.number().int().min(1),
  rule: playbookRuleSchema,
});
export const playbookImportSchema = z.strictObject({
  rules: z.array(playbookRuleSchema).min(1).max(200),
});

export interface PlaybookRuleView extends PlaybookRuleInput {
  id: string;
  source: 'starter' | 'custom' | 'import';
  version: number;
  createdAt: string;
  updatedAt: string;
}

/**
 * Starter rules: common, conservative media-buying heuristics. They are a starting point to be
 * tuned or replaced by the founder's own playbook, never presented as universal truths.
 */
export const STARTER_PLAYBOOK: readonly PlaybookRuleInput[] = [
  {
    name: 'Spend without leads',
    objective: 'lead_generation',
    kpi: 'leads',
    mode: 'absolute',
    operator: 'lt',
    threshold: 1,
    minSpend: 100,
    action: 'pause',
    rationale:
      'A lead campaign that spent a meaningful amount without a single lead is unlikely to recover without changes to targeting, offer or creative.',
    enabled: true,
  },
  {
    name: 'Cost per lead rising',
    objective: 'lead_generation',
    kpi: 'cpl',
    mode: 'change_pct',
    operator: 'gt',
    threshold: 40,
    minSpend: 50,
    action: 'decrease_budget',
    actionPercent: 20,
    rationale:
      'CPL up more than 40% versus the previous period: reduce budget while the cause (audience saturation, creative fatigue, auction pressure) is investigated.',
    enabled: true,
  },
  {
    name: 'Cheap leads, poor quality',
    objective: 'lead_generation',
    kpi: 'lead_quality_rate',
    mode: 'absolute',
    operator: 'lt',
    threshold: 20,
    minSpend: 100,
    action: 'review',
    rationale:
      'Fewer than 20% of leads become qualified: a low CPL is misleading. Review targeting and form friction before scaling.',
    enabled: true,
  },
  {
    name: 'Unprofitable sales campaign',
    objective: 'sales',
    kpi: 'roas',
    mode: 'absolute',
    operator: 'lt',
    threshold: 1,
    minSpend: 100,
    action: 'decrease_budget',
    actionPercent: 30,
    rationale:
      'Revenue below ad spend (ROAS < 1) with meaningful spend: cut budget to limit losses.',
    enabled: true,
  },
  {
    name: 'Scale a strong sales campaign',
    objective: 'sales',
    kpi: 'roas',
    mode: 'absolute',
    operator: 'gt',
    threshold: 3,
    minSpend: 100,
    action: 'increase_budget',
    actionPercent: 20,
    rationale:
      'ROAS above 3 with meaningful spend: scale gradually (≤ 20% at a time) so the platform learning phase is not reset. Always needs approval.',
    enabled: true,
  },
  {
    name: 'Creative fatigue (CTR falling)',
    kpi: 'ctr',
    mode: 'change_pct',
    operator: 'lt',
    threshold: -30,
    minSpend: 50,
    action: 'refresh_creative',
    rationale:
      'CTR down more than 30% versus the previous period usually signals creative fatigue.',
    enabled: true,
  },
  {
    name: 'High frequency',
    objective: 'awareness',
    kpi: 'frequency',
    mode: 'absolute',
    operator: 'gt',
    threshold: 4,
    minSpend: 50,
    action: 'refresh_creative',
    rationale:
      'People see the ads more than 4 times on average (approximate): widen the audience or rotate creatives to avoid fatigue.',
    enabled: true,
  },
];

export interface CampaignSnapshot {
  connectionId: string;
  platform: string;
  campaignId: string;
  campaignName: string;
  objective: Objective | null;
  mock: boolean;
  days: number;
  totals: MetricTotals;
  previous: MetricTotals | null;
}

export type Confidence = 'low' | 'medium' | 'high';
export interface RecommendationEvidence {
  kpi: KpiId;
  mode: 'absolute' | 'change_pct';
  operator: 'gt' | 'lt';
  threshold: number;
  /** KPI value in the period (major units for money). */
  value: number;
  previousValue: number | null;
  /** The value compared with the threshold (the value itself, or the % change). */
  observed: number;
  spend: number;
  minSpend: number;
  days: number;
  impressions: number;
  from: string;
  to: string;
}
export interface RecommendationDraft {
  ruleId: string;
  connectionId: string;
  platform: string;
  campaignId: string;
  campaignName: string;
  action: RuleAction;
  actionPercent: number | null;
  confidence: Confidence;
  mock: boolean;
  evidence: RecommendationEvidence;
}

/**
 * Confidence reflects sample size only: how far spend exceeds the rule's minimum and how many days
 * of data exist. It is not a probability that the action will work.
 */
export function confidenceOf(spend: number, minSpend: number, days: number): Confidence {
  const base = Math.max(minSpend, 1);
  if (spend >= base * 5 && days >= 7) return 'high';
  if (spend >= base * 2 && days >= 3) return 'medium';
  return 'low';
}

/** Evaluates enabled rules against campaign snapshots. Pure and deterministic. */
export function evaluatePlaybook(
  rules: readonly (PlaybookRuleInput & { id: string })[],
  campaigns: readonly CampaignSnapshot[],
  range: { from: string; to: string },
): RecommendationDraft[] {
  const out: RecommendationDraft[] = [];
  for (const c of campaigns) {
    const kpis = computeKpis(c.totals);
    const prevKpis = c.previous ? computeKpis(c.previous) : null;
    const spend = c.totals.spendMicros / 1_000_000;
    for (const r of rules) {
      if (!r.enabled) continue;
      if (r.objective && r.objective !== c.objective) continue;
      if (spend < r.minSpend || spend <= 0) continue;
      const value = kpis[r.kpi];
      if (value === null) continue;
      const previousValue = prevKpis ? prevKpis[r.kpi] : null;
      let observed: number;
      if (r.mode === 'absolute') observed = value;
      else {
        if (previousValue === null || previousValue === 0) continue;
        observed = Math.round(((value - previousValue) / Math.abs(previousValue)) * 10000) / 100;
      }
      const hit = r.operator === 'gt' ? observed > r.threshold : observed < r.threshold;
      if (!hit) continue;
      out.push({
        ruleId: r.id,
        connectionId: c.connectionId,
        platform: c.platform,
        campaignId: c.campaignId,
        campaignName: c.campaignName,
        action: r.action,
        actionPercent: r.actionPercent ?? null,
        confidence: confidenceOf(spend, r.minSpend, c.days),
        mock: c.mock,
        evidence: {
          kpi: r.kpi,
          mode: r.mode,
          operator: r.operator,
          threshold: r.threshold,
          value,
          previousValue,
          observed,
          spend: Math.round(spend * 100) / 100,
          minSpend: r.minSpend,
          days: c.days,
          impressions: c.totals.impressions,
          from: range.from,
          to: range.to,
        },
      });
    }
  }
  return out;
}

// ---- recommendations & feedback ----------------------------------------------------------------
export const RECOMMENDATION_STATUSES = [
  'open',
  'accepted',
  'dismissed',
  'applied',
  'expired',
] as const;
export type RecommendationStatus = (typeof RECOMMENDATION_STATUSES)[number];

export interface RecommendationView extends RecommendationDraft {
  id: string;
  ruleName: string;
  rationale: string;
  status: RecommendationStatus;
  /** "auto" when applied by the autonomy policy, otherwise the deciding user's id. */
  decidedBy: string | null;
  decidedAt: string | null;
  approvalId: string | null;
  useful: boolean | null;
  feedbackNote: string;
  createdAt: string;
  /** Expected impact and risks (see explain.ts). */
  explanation: Explanation;
}

export const recommendationAcceptSchema = z.strictObject({
  /** New absolute daily budget (major units) for budget actions; the UI pre-computes it. */
  dailyBudget: z.number().positive().max(1_000_000).optional(),
  note: z.string().trim().max(1000).optional(),
});
export type RecommendationAccept = z.infer<typeof recommendationAcceptSchema>;
export const recommendationFeedbackSchema = z.strictObject({
  useful: z.boolean(),
  note: z.string().trim().max(1000).optional(),
});
export type RecommendationFeedback = z.infer<typeof recommendationFeedbackSchema>;
export const recommendationDismissSchema = z.strictObject({
  note: z.string().trim().max(1000).optional(),
});

export interface RulePerformance {
  ruleId: string;
  name: string;
  fired: number;
  accepted: number;
  applied: number;
  dismissed: number;
  usefulYes: number;
  usefulNo: number;
  /** Mean % change of the rule's KPI in the lookback window after a decision (accepted/applied). */
  meanOutcomeChangePct: number | null;
  outcomes: number;
}

// ---- settings & autonomy -----------------------------------------------------------------------
export const optimizationSettingsSchema = z.strictObject({
  /** Days of data evaluated by each run (previous period of equal length is the comparison). */
  lookbackDays: z.union([z.literal(7), z.literal(14), z.literal(30)]),
  /** Lets autonomy level 3 auto-pause on high-confidence pause recommendations. */
  autoApplyEnabled: z.boolean(),
  maxAutoActionsPerDay: z.number().int().min(0).max(20),
  version: z.number().int().min(0),
});
export type OptimizationSettingsInput = z.infer<typeof optimizationSettingsSchema>;
export interface OptimizationSettingsView extends Omit<OptimizationSettingsInput, 'version'> {
  version: number;
  autonomyLevel: number;
  /** What the current autonomy level actually allows, for display. */
  effectiveAutoApply: boolean;
  lastRunAt: string | null;
}
export const DEFAULT_OPTIMIZATION_SETTINGS = {
  lookbackDays: 7 as 7 | 14 | 30,
  autoApplyEnabled: false,
  maxAutoActionsPerDay: 3,
};
/** Autonomy policy: the only automatic action is a high-confidence pause at level 3. */
export function mayAutoApply(
  d: Pick<RecommendationDraft, 'action' | 'confidence'>,
  autonomyLevel: number,
  settings: { autoApplyEnabled: boolean },
  emergencyStop: boolean,
): boolean {
  return (
    !emergencyStop &&
    autonomyLevel >= 3 &&
    settings.autoApplyEnabled &&
    d.action === 'pause' &&
    d.confidence === 'high'
  );
}

// ---- experiments -------------------------------------------------------------------------------
export const EXPERIMENT_METRICS = [
  'ctr',
  'conversion_rate',
  'cpl',
  'cpa',
  'view_through_rate',
] as const;
export type ExperimentMetric = (typeof EXPERIMENT_METRICS)[number];
export const experimentCreateSchema = z
  .strictObject({
    name: z.string().trim().min(3).max(120),
    hypothesis: z.string().trim().min(10).max(2000),
    metric: z.enum(EXPERIMENT_METRICS),
    variants: z
      .array(
        z.strictObject({
          label: z.string().trim().min(1).max(60),
          connectionId: z.uuid(),
          campaignId: z.string().trim().min(1).max(120),
        }),
      )
      .min(2)
      .max(4),
    from: z.iso.date(),
    to: z.iso.date(),
  })
  .refine((e) => e.to >= e.from, { error: 'End before start.', path: ['to'] })
  .refine(
    (e) =>
      new Set(e.variants.map((v) => `${v.connectionId}:${v.campaignId}`)).size ===
      e.variants.length,
    { error: 'Each variant must be a different campaign.', path: ['variants'] },
  );
export type ExperimentCreate = z.infer<typeof experimentCreateSchema>;
export const experimentDecisionSchema = z.strictObject({
  status: z.enum(['completed', 'stopped']),
  decision: z.string().trim().max(2000),
});

export interface VariantResult {
  label: string;
  /** Numerator events (clicks, conversions, leads, purchases, thruplays). */
  events: number;
  /** Denominator: impressions, clicks or spend (major units) depending on the metric. */
  exposure: number;
  value: number | null;
  /** Relative difference vs control in %, on the metric's own scale. */
  liftPct: number | null;
  pValue: number | null;
  ciLowPct: number | null;
  ciHighPct: number | null;
  verdict: 'control' | 'better' | 'worse' | 'inconclusive' | 'insufficient_data';
}
export interface ExperimentAnalysis {
  metric: ExperimentMetric;
  alpha: number;
  minEvents: number;
  variants: VariantResult[];
}
export interface ExperimentView extends Omit<ExperimentCreate, 'variants'> {
  id: string;
  variants: ExperimentCreate['variants'];
  status: 'running' | 'completed' | 'stopped';
  decision: string;
  mock: boolean;
  analysis: ExperimentAnalysis;
  createdAt: string;
}

/** Abramowitz–Stegun 7.1.26 approximation of erf (|error| < 1.5e-7). */
function erf(x: number): number {
  const s = Math.sign(x);
  const a = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * a);
  const y =
    1 -
    ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) *
      t *
      Math.exp(-a * a);
  return s * y;
}
export const normalCdf = (z: number) => 0.5 * (1 + erf(z / Math.SQRT2));
const round = (v: number, d = 4) => Math.round(v * 10 ** d) / 10 ** d;

/**
 * Compares each variant with the first (control). Rate metrics (CTR, conversion and view-through
 * rate) use a two-proportion z-test; cost metrics (CPL, CPA) compare event rates per unit of spend
 * with a Poisson z-test. Alpha is Bonferroni-adjusted for several variants, and no verdict is given
 * below `minEvents` events per variant.
 */
export function analyzeExperiment(
  metric: ExperimentMetric,
  variants: readonly { label: string; totals: MetricTotals }[],
  minEvents = 30,
): ExperimentAnalysis {
  const alpha = 0.05 / Math.max(1, variants.length - 1);
  const zCrit = -inverseNormal(alpha / 2);
  const conv = (t: MetricTotals) => t.leads + t.purchases + t.installs;
  const pick = (t: MetricTotals): { events: number; exposure: number } => {
    switch (metric) {
      case 'ctr':
        return { events: t.clicks, exposure: t.impressions };
      case 'conversion_rate':
        return { events: conv(t), exposure: t.clicks };
      case 'view_through_rate':
        return { events: t.thruplays, exposure: t.videoViews };
      case 'cpl':
        return { events: t.leads, exposure: t.spendMicros / 1_000_000 };
      case 'cpa':
        return { events: t.purchases, exposure: t.spendMicros / 1_000_000 };
    }
  };
  const cost = metric === 'cpl' || metric === 'cpa';
  const valueOf = (e: number, x: number) =>
    cost ? (e > 0 ? round(x / e, 2) : null) : x > 0 ? round((e / x) * 100, 3) : null;
  const [control, ...rest] = variants.map((v) => ({ label: v.label, ...pick(v.totals) }));
  if (!control) return { metric, alpha, minEvents, variants: [] };
  const results: VariantResult[] = [
    {
      label: control.label,
      events: control.events,
      exposure: round(control.exposure, 2),
      value: valueOf(control.events, control.exposure),
      liftPct: null,
      pValue: null,
      ciLowPct: null,
      ciHighPct: null,
      verdict: control.events < minEvents ? 'insufficient_data' : 'control',
    },
  ];
  for (const v of rest) {
    const base = {
      label: v.label,
      events: v.events,
      exposure: round(v.exposure, 2),
      value: valueOf(v.events, v.exposure),
    };
    if (
      v.events < minEvents ||
      control.events < minEvents ||
      v.exposure <= 0 ||
      control.exposure <= 0
    ) {
      results.push({
        ...base,
        liftPct: null,
        pValue: null,
        ciLowPct: null,
        ciHighPct: null,
        verdict: 'insufficient_data',
      });
      continue;
    }
    // Event rate per unit of exposure (proportion for rate metrics, events per currency unit for costs).
    const r1 = control.events / control.exposure;
    const r2 = v.events / v.exposure;
    let se: number;
    let sePooled: number;
    if (cost) {
      se = Math.sqrt(control.events / control.exposure ** 2 + v.events / v.exposure ** 2);
      sePooled = se;
    } else {
      const p = (control.events + v.events) / (control.exposure + v.exposure);
      sePooled = Math.sqrt(p * (1 - p) * (1 / control.exposure + 1 / v.exposure));
      se = Math.sqrt((r1 * (1 - r1)) / control.exposure + (r2 * (1 - r2)) / v.exposure);
    }
    const z = sePooled > 0 ? (r2 - r1) / sePooled : 0;
    const pValue = round(2 * (1 - normalCdf(Math.abs(z))), 6);
    // Lift on the metric scale: for costs a higher event rate means a LOWER cost.
    const rateLift = (r2 - r1) / r1;
    const liftPct = round((cost ? r1 / r2 - 1 : rateLift) * 100, 2);
    const lo = (r2 - r1 - zCrit * se) / r1;
    const hi = (r2 - r1 + zCrit * se) / r1;
    const [ciLowPct, ciHighPct] = cost
      ? [round((1 / (1 + hi) - 1) * 100, 2), round((1 / Math.max(1e-9, 1 + lo) - 1) * 100, 2)]
      : [round(lo * 100, 2), round(hi * 100, 2)];
    const significant = pValue < alpha;
    const improved = r2 > r1; // higher event rate = better for every supported metric
    results.push({
      ...base,
      liftPct,
      pValue,
      ciLowPct,
      ciHighPct,
      verdict: !significant ? 'inconclusive' : improved ? 'better' : 'worse',
    });
  }
  return { metric, alpha: round(alpha, 4), minEvents, variants: results };
}

/** Acklam's rational approximation of the inverse standard normal CDF. */
export function inverseNormal(p: number): number {
  const a = [
    -39.69683028665376, 220.9460984245205, -275.9285104469687, 138.357751867269, -30.66479806614716,
    2.506628277459239,
  ];
  const b = [
    -54.47609879822406, 161.5858368580409, -155.6989798598866, 66.80131188771972,
    -13.28068155288572,
  ];
  const c = [
    -0.007784894002430293, -0.3223964580411365, -2.400758277161838, -2.549732539343734,
    4.374664141464968, 2.938163982698783,
  ];
  const d = [0.007784695709041462, 0.3224671290700398, 2.445134137142996, 3.754408661907416];
  const pl = 0.02425;
  const at = (arr: number[], i: number) => arr[i] ?? 0;
  if (p < pl) {
    const q = Math.sqrt(-2 * Math.log(p));
    return (
      (((((at(c, 0) * q + at(c, 1)) * q + at(c, 2)) * q + at(c, 3)) * q + at(c, 4)) * q +
        at(c, 5)) /
      ((((at(d, 0) * q + at(d, 1)) * q + at(d, 2)) * q + at(d, 3)) * q + 1)
    );
  }
  if (p > 1 - pl) return -inverseNormal(1 - p);
  const q = p - 0.5;
  const r = q * q;
  return (
    ((((((at(a, 0) * r + at(a, 1)) * r + at(a, 2)) * r + at(a, 3)) * r + at(a, 4)) * r + at(a, 5)) *
      q) /
    (((((at(b, 0) * r + at(b, 1)) * r + at(b, 2)) * r + at(b, 3)) * r + at(b, 4)) * r + 1)
  );
}

/** AI advisor (Phase 16, ADR-0029): grounded strategy / content / ads advice. Never executes. */
export const ADVISOR_MODES = ['strategy', 'content', 'ads'] as const;
export type AdvisorMode = (typeof ADVISOR_MODES)[number];
export const advisorRequestSchema = z.strictObject({
  mode: z.enum(ADVISOR_MODES),
  question: z.string().trim().min(3).max(2000),
  days: z.number().int().min(7).max(90).default(30),
});
export type AdvisorRequest = z.infer<typeof advisorRequestSchema>;
export interface AdvisorResponse {
  mode: AdvisorMode;
  text: string;
  provider: string;
  model: string;
  /** True when produced by the mock provider: illustrative text, not real advice. */
  mock: boolean;
  /** True when the performance data behind the advice is synthetic (mock ad adapters). */
  dataMock: boolean;
  brandCompliant: boolean;
  grounding: {
    range: { from: string; to: string };
    campaigns: number;
    pendingRecommendations: number;
    expertiseNotes: { id: string; name: string }[];
    knowledge: { documentId: string; title: string }[];
  };
  costMicros: number;
}
