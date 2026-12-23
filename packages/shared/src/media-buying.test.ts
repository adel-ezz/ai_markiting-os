import { describe, expect, it } from 'vitest';
import { emptyTotals, type MetricTotals } from './analytics.js';
import {
  allocateBudget,
  audienceAnalysis,
  DEFAULT_MEDIA_BUYING_TARGETS as T,
  efficiencyKpi,
  fatigueSignal,
  health,
  type AllocationCampaign,
  type DailyMetrics,
} from './media-buying.js';

const tot = (p: Partial<MetricTotals>): MetricTotals => ({ ...emptyTotals(), ...p });
const M = 1_000_000;

describe('efficiency and health', () => {
  it('picks the objective-appropriate KPI', () => {
    expect(efficiencyKpi('lead_generation', tot({}))).toBe('cpl');
    expect(efficiencyKpi('sales', tot({ revenueMicros: 1 }))).toBe('roas');
    expect(efficiencyKpi('sales', tot({}))).toBe('cpa');
    expect(efficiencyKpi('awareness', tot({}))).toBe('cpm');
  });
  it('judges against targets only with enough spend and results', () => {
    const t = { ...T, targetCpl: 10 };
    expect(health('lead_generation', tot({ spendMicros: 400 * M, leads: 50 }), t).status).toBe(
      'good',
    );
    expect(health('lead_generation', tot({ spendMicros: 550 * M, leads: 50 }), t).status).toBe(
      'watch',
    );
    expect(health('lead_generation', tot({ spendMicros: 900 * M, leads: 50 }), t).status).toBe(
      'poor',
    );
    expect(health('lead_generation', tot({ spendMicros: 900 * M, leads: 3 }), t).status).toBe(
      'insufficient_data',
    );
    expect(health('lead_generation', tot({ spendMicros: 400 * M, leads: 50 }), T).status).toBe(
      'no_target',
    );
    const roas = health(
      'sales',
      tot({ spendMicros: 100 * M, purchases: 20, revenueMicros: 500 * M }),
      {
        ...T,
        targetRoas: 4,
      },
    );
    expect(roas).toMatchObject({ kpi: 'roas', value: 5, status: 'good' });
  });
});

describe('fatigue', () => {
  const day = (d: number, ctr: number, freq: number): DailyMetrics => ({
    ...tot({ impressions: 1000, clicks: Math.round(1000 * ctr), reach: Math.round(1000 / freq) }),
    day: `2026-12-${String(d).padStart(2, '0')}`,
  });
  it('signals a CTR drop between halves, with frequency as extra evidence', () => {
    const rows = [1, 2, 3, 4, 5, 6, 7, 8].map((d) => day(d, d <= 4 ? 0.02 : 0.012, d <= 4 ? 2 : 4));
    const s = fatigueSignal(rows, T);
    expect(s).toMatchObject({ ctrDropPct: 40, frequencyHigh: true });
  });
  it('stays silent for stable CTR, short windows or thin data', () => {
    expect(
      fatigueSignal(
        [1, 2, 3, 4, 5, 6, 7, 8].map((d) => day(d, 0.02, 2)),
        T,
      ),
    ).toBeNull();
    expect(
      fatigueSignal(
        [1, 2, 3].map((d) => day(d, 0.02, 2)),
        T,
      ),
    ).toBeNull();
    expect(
      fatigueSignal(
        [1, 2, 3, 4, 5, 6].map((d) => day(d, d < 4 ? 0.02 : 0.01, 2)),
        T,
        1e9,
      ),
    ).toBeNull();
  });
});

describe('audiences', () => {
  it('flags audiences converting above or below their share of spend', () => {
    const rows = audienceAnalysis(
      'lead_generation',
      [
        { adSetId: 'a', adSetName: 'A', totals: tot({ spendMicros: 600 * M, leads: 90 }) },
        { adSetId: 'b', adSetName: 'B', totals: tot({ spendMicros: 400 * M, leads: 10 }) },
      ],
      T,
    );
    expect(rows[0]).toMatchObject({ verdict: 'scale_candidate', efficiencyIndex: 1.5 });
    expect(rows[1]).toMatchObject({ verdict: 'underperformer', efficiencyIndex: 0.25 });
  });
});

describe('budget allocation', () => {
  const camp = (
    id: string,
    budget: number | null,
    spend: number,
    leads: number,
    currency = 'USD',
  ): AllocationCampaign => ({
    connectionId: 'c',
    platform: 'meta',
    campaignId: id,
    campaignName: id,
    objective: 'lead_generation',
    currency,
    mock: true,
    dailyBudgetMicros: budget === null ? null : budget * M,
    totals: tot({ spendMicros: spend * M, leads }),
  });
  it('moves budget from the least to the most efficient campaign, budget-neutral', () => {
    const p = allocateBudget([camp('good', 100, 500, 100), camp('bad', 100, 500, 25)], T);
    expect(p).toHaveLength(2);
    const dec = p.find((x) => x.direction === 'decrease');
    const inc = p.find((x) => x.direction === 'increase');
    expect(dec).toMatchObject({ campaignId: 'bad', proposedDailyBudgetMicros: 80 * M });
    expect(inc).toMatchObject({ campaignId: 'good', proposedDailyBudgetMicros: 120 * M });
    const before = p.reduce((s, x) => s + x.currentDailyBudgetMicros, 0);
    const after = p.reduce((s, x) => s + x.proposedDailyBudgetMicros, 0);
    expect(after).toBe(before);
  });
  it('never mixes currencies, skips thin data, small gaps and ad-set budgets', () => {
    expect(allocateBudget([camp('a', 100, 500, 100), camp('b', 100, 500, 25, 'EUR')], T)).toEqual(
      [],
    );
    expect(allocateBudget([camp('a', 100, 500, 100), camp('b', 100, 500, 5)], T)).toEqual([]);
    expect(allocateBudget([camp('a', 100, 500, 100), camp('b', 100, 500, 90)], T)).toEqual([]);
    expect(allocateBudget([camp('a', 100, 500, 100), camp('b', null, 500, 25)], T)).toEqual([]);
  });
});
