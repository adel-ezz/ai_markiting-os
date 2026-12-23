import { describe, expect, it } from 'vitest';
import { KPIS, OBJECTIVE_PROFILES, OBJECTIVES } from './objectives.js';
import { buildPlanSkeleton, planGenerateSchema, PlanInputError } from './planning.js';

const base = (o: (typeof OBJECTIVES)[number], extra: Record<string, unknown> = {}) =>
  planGenerateSchema.parse({
    name: 'Plan',
    objective: o,
    budget: 1000,
    startDate: '2027-01-01',
    endDate: '2027-01-30',
    ...extra,
  });

describe('objective profiles', () => {
  it('never lists a KPI as both measured and misleading, and only known KPIs', () => {
    for (const o of OBJECTIVES) {
      const p = OBJECTIVE_PROFILES[o];
      const used = [...p.primary, ...p.secondary];
      for (const k of [...used, ...p.misleading]) expect(KPIS).toHaveProperty(k);
      for (const k of p.misleading) expect(used).not.toContain(k);
      expect(p.primary.length).toBeGreaterThan(0);
    }
  });
});

describe('buildPlanSkeleton', () => {
  it.each(OBJECTIVES)('uses only objective-appropriate KPIs for %s', (o) => {
    const plan = buildPlanSkeleton(base(o));
    const ids = plan.kpis.map((k) => k.id);
    expect(ids.slice(0, OBJECTIVE_PROFILES[o].primary.length)).toEqual([
      ...OBJECTIVE_PROFILES[o].primary,
    ]);
    for (const m of OBJECTIVE_PROFILES[o].misleading) expect(ids).not.toContain(m);
  });

  it('awareness plans are not judged by CPL', () => {
    expect(() => buildPlanSkeleton(base('awareness', { targets: { cpl: 5 } }))).toThrow(
      PlanInputError,
    );
    expect(buildPlanSkeleton(base('lead_generation', { targets: { cpl: 5 } })).kpis[1]).toEqual({
      id: 'cpl',
      tier: 'primary',
      target: 5,
    });
  });

  it('rejects unknown KPIs', () => {
    expect(() => buildPlanSkeleton(base('sales', { targets: { bogus: 1 } }))).toThrow(
      /Unknown KPI/,
    );
  });

  it('splits the budget exactly across channels', () => {
    const plan = buildPlanSkeleton(
      base('sales', { budget: 1000.01, channels: ['meta', 'google', 'snapchat'] }),
    );
    const sum = plan.budgetSplit.reduce((a, b) => a + Math.round(b.amount * 100), 0);
    expect(sum).toBe(100001);
    expect(plan.budgetSplit[2]?.amount).toBeLessThan(plan.budgetSplit[0]?.amount ?? 0);
  });

  it('defaults channels from the objective and builds a contiguous timeline', () => {
    const plan = buildPlanSkeleton(base('video_views'));
    expect(plan.channels).toEqual(['tiktok', 'youtube', 'instagram']);
    expect(plan.timeline.map((t) => t.phase)).toEqual(['setup', 'learning', 'optimization']);
    expect(plan.timeline[0]?.start).toBe('2027-01-01');
    expect(plan.timeline[2]?.end).toBe('2027-01-30');
    expect(buildPlanSkeleton(base('reach', { endDate: '2027-01-03' })).timeline).toHaveLength(1);
  });

  it('rejects inverted or over-long date ranges', () => {
    expect(
      planGenerateSchema.safeParse({
        name: 'P',
        objective: 'sales',
        budget: 1,
        startDate: '2027-02-01',
        endDate: '2027-01-01',
      }).success,
    ).toBe(false);
    expect(
      planGenerateSchema.safeParse({
        name: 'P',
        objective: 'sales',
        budget: 1,
        startDate: '2027-01-01',
        endDate: '2028-06-01',
      }).success,
    ).toBe(false);
  });
});
