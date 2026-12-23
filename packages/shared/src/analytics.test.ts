import { describe, expect, it } from 'vitest';
import {
  addTotals,
  computeKpis,
  csvCell,
  emptyTotals,
  previousPeriod,
  scorecard,
  type MetricTotals,
} from './analytics.js';

// Fixture: 10 000 impressions, 4 000 reach, 200 clicks, spend 150.00, revenue 600.00.
const fixture: MetricTotals = {
  ...emptyTotals(),
  impressions: 10_000,
  reach: 4_000,
  clicks: 200,
  landingPageViews: 160,
  engagements: 300,
  videoViews: 2_000,
  thruplays: 500,
  leads: 10,
  purchases: 6,
  installs: 0,
  spendMicros: 150_000_000,
  revenueMicros: 600_000_000,
};

describe('KPI engine', () => {
  it('computes the catalogue from fixture totals', () => {
    const k = computeKpis(fixture, 'sales');
    expect(k.spend).toBe(150);
    expect(k.cpm).toBeCloseTo(15, 10);
    expect(k.ctr).toBeCloseTo(2, 10);
    expect(k.cpc).toBeCloseTo(0.75, 10);
    expect(k.frequency).toBeCloseTo(2.5, 10);
    expect(k.engagement_rate).toBeCloseTo(3, 10);
    expect(k.cpe).toBeCloseTo(0.5, 10);
    expect(k.cost_per_thruplay).toBeCloseTo(0.3, 10);
    expect(k.view_through_rate).toBeCloseTo(25, 10);
    expect(k.cpl).toBeCloseTo(15, 10);
    expect(k.cpa).toBeCloseTo(25, 10);
    expect(k.roas).toBeCloseTo(4, 10);
    expect(k.revenue).toBe(600);
    expect(k.conversion_rate).toBeCloseTo(3, 10); // purchases / clicks for sales
    expect(computeKpis(fixture, 'lead_generation').conversion_rate).toBeCloseTo(5, 10);
  });

  it('returns null, never 0 or Infinity, for undefined ratios and missing CRM data', () => {
    const k = computeKpis(emptyTotals());
    for (const id of ['cpm', 'ctr', 'cpc', 'cpl', 'cpa', 'roas', 'cpi', 'frequency'] as const)
      expect(k[id]).toBeNull();
    expect(k.lead_quality_rate).toBeNull();
    expect(k.cac).toBeNull();
    expect(k.ad_recall_lift).toBeNull();
    const withCrm = computeKpis({ ...fixture, qualifiedLeads: 4, newCustomers: 5 });
    expect(withCrm.lead_quality_rate).toBeCloseTo(40, 10);
    expect(withCrm.cac).toBeCloseTo(30, 10);
  });

  it('adds totals', () => {
    const t = addTotals(fixture, fixture);
    expect(t.clicks).toBe(400);
    expect(t.spendMicros).toBe(300_000_000);
    expect(t.qualifiedLeads).toBeUndefined();
  });
});

describe('objective-specific scorecards', () => {
  it('judges awareness by reach/CPM/frequency and never by CPL', () => {
    const s = scorecard('awareness', fixture);
    expect(s.primary.map((i) => i.id)).toEqual(['reach', 'cpm', 'frequency']);
    expect(s.notUsed).toContain('cpl');
    expect([...s.primary, ...s.secondary].some((i) => i.id === 'cpl')).toBe(false);
    expect(s.primary.find((i) => i.id === 'reach')?.approximate).toBe(true);
  });

  it('judges lead generation by leads/CPL and sales by ROAS/CPA', () => {
    expect(scorecard('lead_generation', fixture).primary.map((i) => i.id)).toEqual([
      'leads',
      'cpl',
      'lead_quality_rate',
    ]);
    const sales = scorecard('sales', fixture);
    expect(sales.primary.map((i) => i.id)).toEqual(['roas', 'cpa', 'revenue']);
    expect(sales.notUsed).toEqual(expect.arrayContaining(['reach', 'cpm']));
  });

  it('reports change direction against the KPI goal', () => {
    const worse = { ...fixture, spendMicros: 300_000_000 }; // CPL doubles
    const s = scorecard('lead_generation', worse, fixture);
    const cpl = s.primary.find((i) => i.id === 'cpl');
    expect(cpl?.change).toBeCloseTo(1, 10);
    expect(cpl?.improved).toBe(false);
    const leads = s.primary.find((i) => i.id === 'leads');
    expect(leads?.change).toBe(0);
    expect(leads?.improved).toBeNull();
  });

  it('uses a generic scorecard for unknown objectives', () => {
    const s = scorecard(null, fixture);
    expect(s.primary.map((i) => i.id)).toEqual(['spend', 'impressions', 'clicks']);
    expect(s.notUsed).toEqual([]);
  });
});

describe('helpers', () => {
  it('computes the previous same-length period', () => {
    expect(previousPeriod({ from: '2026-11-08', to: '2026-11-14' })).toEqual({
      from: '2026-11-01',
      to: '2026-11-07',
    });
    expect(previousPeriod({ from: '2026-03-01', to: '2026-03-01' })).toEqual({
      from: '2026-02-28',
      to: '2026-02-28',
    });
  });

  it('neutralises CSV formula injection and quotes', () => {
    expect(csvCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
    expect(csvCell('+1')).toBe("'+1");
    expect(csvCell('-2')).toBe("'-2");
    expect(csvCell('@SUM')).toBe("'@SUM");
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell(null)).toBe('');
    expect(csvCell(12.5)).toBe('12.5');
    expect(csvCell(-0.25)).toBe('-0.25'); // numbers are data, not formulas
    expect(csvCell(Number.NaN)).toBe('');
  });
});

describe('report periods', () => {
  // Wednesday 2026-12-16
  const now = new Date('2026-12-16T10:00:00Z');
  it('finds the last complete week and month', async () => {
    const { lastCompletePeriod } = await import('./analytics.js');
    expect(lastCompletePeriod('weekly', now)).toEqual({ from: '2026-12-07', to: '2026-12-13' });
    expect(lastCompletePeriod('monthly', now)).toEqual({ from: '2026-11-01', to: '2026-11-30' });
    expect(lastCompletePeriod('monthly', new Date('2026-01-05T00:00:00Z'))).toEqual({
      from: '2025-12-01',
      to: '2025-12-31',
    });
  });
  it('schedules the next run on Monday / the 1st at 06:00 UTC', async () => {
    const { nextRunAt } = await import('./analytics.js');
    expect(nextRunAt('weekly', now).toISOString()).toBe('2026-12-21T06:00:00.000Z');
    expect(nextRunAt('monthly', now).toISOString()).toBe('2027-01-01T06:00:00.000Z');
  });
});
