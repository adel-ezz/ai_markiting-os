/**
 * Shared explanation contract for every recommendation the product makes (Phase 22).
 *
 * Each recommendation already carries its reasoning (rule, factors or signals) and its supporting
 * data. This module adds the two remaining parts in one place, so the three recommendation sources
 * (optimization rules, intelligence report, daily action plan) describe them identically:
 *
 * - expected impact: what carrying it out is meant to change, with an amount only when the data
 *   gives one directly (never a forecast of results);
 * - risks: what can go wrong if it is carried out, as stable codes the UI translates.
 *
 * Deterministic and data-only: nothing here calls a model.
 */
export const IMPACT_KINDS = [
  'reduce_waste',
  'grow_results',
  'improve_quality',
  'protect_budget',
  'restore_delivery',
  'learn',
] as const;
export type ImpactKind = (typeof IMPACT_KINDS)[number];

export const RISK_CODES = [
  'volume_loss',
  'learning_reset',
  'diminishing_returns',
  'unproven_variant',
  'attribution_gap',
  'tracking_fault',
  'small_sample',
  'synthetic_data',
] as const;
export type RiskCode = (typeof RISK_CODES)[number];

export interface ExpectedImpact {
  kind: ImpactKind;
  /**
   * Money at stake per the data (major units), e.g. the spend a pause stops or the excess over
   * baseline in a spike. Null when the data gives no direct amount. Not a promised saving.
   */
  amount: number | null;
  currency: string | null;
}
export interface Explanation {
  impact: ExpectedImpact;
  risks: RiskCode[];
}

const round2 = (n: number) => Math.round(n * 100) / 100;
const money = (n: number | null, currency: string | null) =>
  n !== null && Number.isFinite(n) && n > 0 && currency ? round2(n) : null;

function withCommon(
  base: RiskCode[],
  o: { confidence?: 'high' | 'medium' | 'low' | null; mock?: boolean },
): RiskCode[] {
  const out = new Set(base);
  if (o.confidence === 'low') out.add('small_sample');
  if (o.mock) out.add('synthetic_data');
  return RISK_CODES.filter((r) => out.has(r));
}

/** Optimization-rule recommendations (Phase 17). */
export function explainRuleAction(r: {
  action: 'pause' | 'decrease_budget' | 'increase_budget' | 'refresh_creative' | 'review';
  actionPercent: number | null;
  spend: number;
  currency: string | null;
  confidence: 'high' | 'medium' | 'low';
  mock: boolean;
}): Explanation {
  const pct = (r.actionPercent ?? 0) / 100;
  const table: Record<typeof r.action, [ImpactKind, number | null, RiskCode[]]> = {
    pause: ['reduce_waste', r.spend, ['volume_loss']],
    decrease_budget: ['reduce_waste', r.spend * pct, ['volume_loss', 'learning_reset']],
    increase_budget: ['grow_results', r.spend * pct, ['diminishing_returns', 'learning_reset']],
    refresh_creative: ['improve_quality', null, ['unproven_variant', 'learning_reset']],
    review: ['learn', null, []],
  };
  const [kind, amount, risks] = table[r.action];
  return {
    impact: { kind, amount: money(amount, r.currency), currency: r.currency },
    risks: withCommon(risks, r),
  };
}

/** Intelligence-report recommendations (Phase 21). */
export function explainIntelAction(r: {
  action: string;
  confidence: 'high' | 'medium' | 'low';
  mock: boolean;
  currency: string | null;
  /** True when a factor comes from CRM data (lead quality, sales, revenue). */
  usesCrm: boolean;
}): Explanation {
  const table: Record<string, [ImpactKind, RiskCode[]]> = {
    shift_budget: ['grow_results', ['learning_reset', 'diminishing_returns']],
    shift_platform: ['grow_results', ['learning_reset', 'diminishing_returns']],
    fix_lead_quality: ['improve_quality', ['volume_loss']],
    test_objective: ['learn', ['unproven_variant']],
    refresh_creative: ['improve_quality', ['unproven_variant', 'learning_reset']],
    scale_audience: ['grow_results', ['diminishing_returns']],
    trim_audience: ['reduce_waste', ['volume_loss']],
  };
  const [kind, risks] = table[r.action] ?? (['learn', []] as [ImpactKind, RiskCode[]]);
  return {
    impact: { kind, amount: null, currency: r.currency },
    risks: withCommon(r.usesCrm ? [...risks, 'attribution_gap'] : risks, r),
  };
}

export { money as impactAmount };
