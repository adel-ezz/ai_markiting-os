import { describe, expect, it } from 'vitest';
import { emptyTotals, type MetricTotals } from './analytics.js';
import {
  analyzeExperiment,
  confidenceOf,
  evaluatePlaybook,
  inverseNormal,
  mayAutoApply,
  normalCdf,
  playbookRuleSchema,
  STARTER_PLAYBOOK,
  type CampaignSnapshot,
} from './optimization.js';

const t = (o: Partial<MetricTotals>): MetricTotals => ({ ...emptyTotals(), ...o });
const snap = (o: Partial<CampaignSnapshot>): CampaignSnapshot => ({
  connectionId: 'c',
  platform: 'meta',
  campaignId: 'x',
  campaignName: 'X',
  objective: 'lead_generation',
  mock: true,
  days: 7,
  totals: t({}),
  previous: null,
  ...o,
});
const rules = STARTER_PLAYBOOK.map((r, i) => ({ ...r, id: `r${String(i)}` }));
const range = { from: '2026-12-01', to: '2026-12-07' };

describe('playbook rules', () => {
  it('starter rules are valid and budget actions require a percentage', () => {
    for (const r of STARTER_PLAYBOOK) expect(playbookRuleSchema.safeParse(r).success).toBe(true);
    const bad = playbookRuleSchema.safeParse({ ...STARTER_PLAYBOOK[1], actionPercent: undefined });
    expect(bad.success).toBe(false);
  });
});

describe('decision engine', () => {
  it('fires with full evidence and respects objective and min spend', () => {
    const noLeads = snap({
      totals: t({ spendMicros: 600_000_000, impressions: 50_000, clicks: 400 }),
    });
    const out = evaluatePlaybook(rules, [noLeads], range);
    const pause = out.find((r) => r.action === 'pause');
    expect(pause?.evidence).toMatchObject({
      kpi: 'leads',
      value: 0,
      observed: 0,
      threshold: 1,
      spend: 600,
    });
    expect(pause?.confidence).toBe('high');
    // Same data for an awareness campaign: the lead rules do not apply.
    expect(
      evaluatePlaybook(rules, [{ ...noLeads, objective: 'awareness' }], range).some(
        (r) => r.action === 'pause',
      ),
    ).toBe(false);
    // Below min spend: nothing.
    expect(
      evaluatePlaybook(rules, [snap({ totals: t({ spendMicros: 10_000_000 }) })], range),
    ).toEqual([]);
  });
  it('change_pct rules need a previous value and compare the % change', () => {
    const cur = t({ spendMicros: 300_000_000, leads: 10, impressions: 1000, clicks: 10 });
    const prev = t({ spendMicros: 300_000_000, leads: 20, impressions: 1000, clicks: 20 });
    const out = evaluatePlaybook(rules, [snap({ totals: cur, previous: prev })], range);
    const cpl = out.find((r) => r.evidence.kpi === 'cpl');
    expect(cpl?.evidence.observed).toBe(100); // CPL 30 vs 15
    expect(cpl?.actionPercent).toBe(20);
    expect(out.find((r) => r.evidence.kpi === 'ctr')?.evidence.observed).toBe(-50);
    expect(
      evaluatePlaybook(rules, [snap({ totals: cur })], range).some((r) => r.evidence.kpi === 'cpl'),
    ).toBe(false);
  });
  it('confidence reflects sample size only', () => {
    expect(confidenceOf(500, 100, 7)).toBe('high');
    expect(confidenceOf(500, 100, 2)).toBe('low');
    expect(confidenceOf(250, 100, 3)).toBe('medium');
  });
  it('autonomy: only high-confidence pauses at level 3 with auto-apply on and no emergency stop', () => {
    const d = { action: 'pause' as const, confidence: 'high' as const };
    expect(mayAutoApply(d, 3, { autoApplyEnabled: true }, false)).toBe(true);
    expect(mayAutoApply(d, 2, { autoApplyEnabled: true }, false)).toBe(false);
    expect(mayAutoApply(d, 3, { autoApplyEnabled: false }, false)).toBe(false);
    expect(mayAutoApply(d, 3, { autoApplyEnabled: true }, true)).toBe(false);
    expect(mayAutoApply({ ...d, confidence: 'medium' }, 3, { autoApplyEnabled: true }, false)).toBe(
      false,
    );
    for (const action of [
      'increase_budget',
      'decrease_budget',
      'refresh_creative',
      'review',
    ] as const)
      expect(
        mayAutoApply({ action, confidence: 'high' }, 3, { autoApplyEnabled: true }, false),
      ).toBe(false);
  });
});

describe('experiment statistics', () => {
  it('normal helpers are accurate', () => {
    expect(normalCdf(1.959964)).toBeCloseTo(0.975, 5);
    expect(inverseNormal(0.025)).toBeCloseTo(-1.959964, 5);
  });
  it('two-proportion test: large real CTR difference is significant, tiny one is not', () => {
    const a = analyzeExperiment('ctr', [
      { label: 'A', totals: t({ impressions: 100_000, clicks: 1000 }) },
      { label: 'B', totals: t({ impressions: 100_000, clicks: 1200 }) },
      { label: 'C', totals: t({ impressions: 100_000, clicks: 1010 }) },
    ]);
    expect(a.alpha).toBe(0.025);
    expect(a.variants[1]).toMatchObject({ verdict: 'better', liftPct: 20 });
    expect(a.variants[1]?.pValue).toBeLessThan(0.001);
    expect(a.variants[2]?.verdict).toBe('inconclusive');
    expect((a.variants[1]?.ciLowPct ?? 0) > 0).toBe(true);
  });
  it('cost metrics: lower CPL is better and no verdict without enough events', () => {
    const a = analyzeExperiment('cpl', [
      { label: 'A', totals: t({ spendMicros: 1_000_000_000, leads: 100 }) },
      { label: 'B', totals: t({ spendMicros: 1_000_000_000, leads: 160 }) },
    ]);
    expect(a.variants[0]?.value).toBe(10);
    expect(a.variants[1]?.value).toBe(6.25);
    expect(a.variants[1]).toMatchObject({ verdict: 'better', liftPct: -37.5 });
    const ci = [a.variants[1]?.ciLowPct ?? 0, a.variants[1]?.ciHighPct ?? 0];
    expect(ci[0]).toBeLessThan(-37.5);
    expect(ci[1]).toBeGreaterThan(-37.5);
    const small = analyzeExperiment('cpl', [
      { label: 'A', totals: t({ spendMicros: 100_000_000, leads: 5 }) },
      { label: 'B', totals: t({ spendMicros: 100_000_000, leads: 20 }) },
    ]);
    expect(small.variants.map((v) => v.verdict)).toEqual([
      'insufficient_data',
      'insufficient_data',
    ]);
  });
});
