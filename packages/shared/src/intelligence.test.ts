import { describe, expect, it } from 'vitest';
import { emptyTotals, type MetricTotals } from './analytics.js';
import { emptyFunnel, type FunnelCounts } from './crm.js';
import {
  benchmarkVerdict,
  buildRecommendations,
  decisionDraftFor,
  expertiseFromNote,
  economics,
  expertiseInputSchema,
  expertiseMatches,
  judgeOutcome,
  reliabilityOf,
  STARTER_EXPERTISE,
  successRate,
  type IntelCampaign,
  type IntelInput,
  type IntelRecommendation,
} from './intelligence.js';
import { DEFAULT_MEDIA_BUYING_TARGETS } from './media-buying.js';

const totals = (o: Partial<MetricTotals>): MetricTotals => ({ ...emptyTotals(), ...o });
const funnel = (o: Partial<FunnelCounts>): FunnelCounts => ({ ...emptyFunnel(), ...o });
const camp = (o: Partial<IntelCampaign> & { campaignId: string }): IntelCampaign => ({
  platform: 'meta',
  campaignName: o.campaignId,
  objective: 'lead_generation',
  currency: 'USD',
  mock: false,
  dailyBudgetMicros: 100_000_000,
  totals: totals({}),
  crm: null,
  fatigue: null,
  audiences: [],
  ...o,
});
const input = (campaigns: IntelCampaign[], o: Partial<IntelInput> = {}): IntelInput => ({
  campaigns,
  targets: DEFAULT_MEDIA_BUYING_TARGETS,
  grossMarginPct: null,
  industry: null,
  expertise: [],
  reliability: {},
  ...o,
});

// Cheap leads that rarely qualify vs. dearer leads that buy: the core "not CPL alone" case.
const cheap = camp({
  campaignId: 'cheap',
  totals: totals({ spendMicros: 1_000_000_000, leads: 200, impressions: 100_000, clicks: 2000 }),
  crm: funnel({ leads: 200, qualified: 10, won: 2, wonValueMicros: 2_000_000_000 }),
});
const good = camp({
  campaignId: 'good',
  totals: totals({ spendMicros: 1_000_000_000, leads: 50, impressions: 80_000, clicks: 1500 }),
  crm: funnel({ leads: 50, qualified: 30, won: 10, wonValueMicros: 10_000_000_000 }),
});

describe('economics', () => {
  it('prefers CRM outcomes and computes profit on ad spend with a margin', () => {
    const e = economics(good.totals, good.crm, 40);
    expect(e).toMatchObject({
      spend: 1000,
      leads: 50,
      costPerLead: 20,
      costPerQualified: 33.33,
      cac: 100,
      revenue: 10000,
      roas: 10,
      leadQualityRate: 60,
      grossProfit: 3000,
      poas: 3,
    });
    expect(
      economics(totals({ spendMicros: 1e6, leads: 1 }), null, null).leadQualityRate,
    ).toBeNull();
  });
});

describe('buildRecommendations', () => {
  it('moves budget by profit, not by cost per lead, and explains it', () => {
    const recs = buildRecommendations(input([cheap, good], { grossMarginPct: 40 }));
    const shift = recs.find((r) => r.action === 'shift_budget');
    expect(shift).toMatchObject({
      subject: { campaignId: 'cheap' },
      counterpart: { campaignId: 'good' },
      metric: 'poas',
      shiftPct: 20,
    });
    // CPL is shown as context: the cheaper-per-lead campaign is the one losing budget.
    const cpl = shift?.factors.filter((f) => f.id === 'cpl');
    expect(cpl?.map((f) => [f.subject, f.value, f.effect])).toEqual([
      ['self', 5, 'context'],
      ['counterpart', 20, 'context'],
    ]);
    expect(shift?.factors.find((f) => f.id === 'poas' && f.subject === 'self')?.source).toBe('crm');
  });

  it('falls back from profit to ROAS, CAC and cost per qualified lead as data allows', () => {
    expect(
      buildRecommendations(input([cheap, good])).find((r) => r.action === 'shift_budget')?.metric,
    ).toBe('roas');
    const noRevenue = [cheap, good].map((c) => ({
      ...c,
      crm: { ...(c.crm ?? emptyFunnel()), won: 0, wonValueMicros: 0 },
    }));
    expect(
      buildRecommendations(input(noRevenue)).find((r) => r.action === 'shift_budget')?.metric,
    ).toBe('costPerQualified');
  });

  it('flags cheap leads of poor quality', () => {
    const r = buildRecommendations(input([cheap, good])).find(
      (x) => x.action === 'fix_lead_quality',
    );
    expect(r?.subject?.campaignId).toBe('cheap');
    expect(r?.factors.find((f) => f.id === 'lead_quality_rate')).toMatchObject({
      value: 5,
      benchmark: 32.5,
    });
  });

  it('never compares different objectives or currencies, and needs enough data', () => {
    const other = { ...good, currency: 'EUR' };
    expect(
      buildRecommendations(input([cheap, other])).filter((r) => r.category === 'budget'),
    ).toEqual([]);
    const tiny = { ...good, totals: totals({ spendMicros: 10_000_000, leads: 2 }), crm: null };
    expect(
      buildRecommendations(input([cheap, tiny])).filter((r) => r.category === 'budget'),
    ).toEqual([]);
    const awareness = { ...good, objective: 'awareness' as const };
    expect(
      buildRecommendations(input([cheap, awareness])).filter((r) => r.category === 'budget'),
    ).toEqual([]);
  });

  it('compares platforms and suggests testing a lead objective for traffic campaigns with CRM leads', () => {
    const tiktok = { ...good, platform: 'tiktok', campaignId: 't1' };
    const traffic = camp({
      campaignId: 'tr',
      objective: 'traffic',
      totals: totals({ spendMicros: 500_000_000, clicks: 5000 }),
      crm: funnel({ leads: 30, qualified: 9 }),
    });
    const recs = buildRecommendations(input([cheap, tiktok, traffic]));
    expect(recs.find((r) => r.action === 'shift_platform')).toMatchObject({
      subject: { platform: 'meta' },
      counterpart: { platform: 'tiktok' },
    });
    expect(recs.find((r) => r.action === 'test_objective')?.subject?.campaignId).toBe('tr');
  });

  it('turns fatigue and audience verdicts into creative and audience recommendations', () => {
    const c = camp({
      campaignId: 'f',
      totals: totals({ spendMicros: 200_000_000, leads: 5 }),
      fatigue: {
        ctrFirst: 2,
        ctrSecond: 1,
        ctrDropPct: 50,
        frequencyFirst: 2,
        frequencySecond: 4,
        frequencyHigh: true,
      },
      audiences: [
        {
          adSetId: 'a1',
          adSetName: 'Lookalike',
          spendShare: 0.3,
          resultShare: 0.6,
          efficiencyIndex: 2,
          verdict: 'scale_candidate',
          kpi: 'cpl',
          value: 10,
        },
        {
          adSetId: 'a2',
          adSetName: 'Broad',
          spendShare: 0.7,
          resultShare: 0.4,
          efficiencyIndex: 0.57,
          verdict: 'underperformer',
          kpi: 'cpl',
          value: 30,
        },
      ],
    });
    const actions = buildRecommendations(input([c]))
      .map((r) => r.action)
      .sort();
    expect(actions).toEqual(['refresh_creative', 'scale_audience', 'trim_audience']);
  });

  it('ranks by learned reliability and attaches matching expertise and benchmarks', () => {
    const expertise = [
      ...STARTER_EXPERTISE.map((e, i) => ({ ...e, id: `e${String(i)}` })),
      {
        id: 'bench',
        kind: 'benchmark' as const,
        title: 'Clinic ROAS',
        tags: { platforms: [], objectives: [], industries: ['clinic'], categories: [] },
        benchmark: { kpi: 'roas' as const, good: 4, poor: 1 },
        enabled: true,
      },
    ];
    const base = input([cheap, good], { expertise, industry: 'Dental clinic' });
    const plain = buildRecommendations(base).find((r) => r.action === 'shift_budget');
    expect(plain?.expertise.map((e) => e.id)).toEqual(['e0', 'e1']);
    // The industry benchmark applies to the ROAS the comparison used.
    expect(plain?.factors.find((f) => f.source === 'expertise')?.id).toBe('benchmark_average');
    const good4 = buildRecommendations({
      ...base,
      reliability: { 'budget:shift_budget': { success: 8, failure: 0, inconclusive: 1 } },
    }).find((r) => r.action === 'shift_budget');
    const bad4 = buildRecommendations({
      ...base,
      reliability: { 'budget:shift_budget': { success: 0, failure: 8, inconclusive: 0 } },
    }).find((r) => r.action === 'shift_budget');
    expect(good4?.history?.successRate).toBe(0.9);
    expect((good4?.score ?? 0) > (bad4?.score ?? 0)).toBe(true);
    expect(good4?.factors.find((f) => f.id === 'history_success_rate')?.effect).toBe('supports');
    expect(good4?.factors.find((f) => f.id === 'roas' && f.subject === 'self')?.benchmark).toBe(4);
  });

  it('is deterministic', () => {
    const a = buildRecommendations(input([cheap, good]));
    expect(buildRecommendations(input([good, cheap]))).toEqual(a);
  });
});

describe('expertise and learning', () => {
  it('validates entries and matches tags', () => {
    expect(
      expertiseInputSchema.safeParse({ kind: 'benchmark', title: 'x', body: 'y' }).success,
    ).toBe(false);
    expect(
      expertiseInputSchema.safeParse({
        kind: 'benchmark',
        title: 'CPL target',
        body: 'Lead cost for clinics.',
        benchmark: { kpi: 'cpl', good: 30, poor: 10 },
      }).success,
    ).toBe(false); // good must be lower than poor for a cost KPI
    const e = expertiseInputSchema.parse({
      kind: 'principle',
      title: 'Only TikTok',
      body: 'A TikTok-only principle.',
      tags: { platforms: ['tiktok'] },
    });
    const ctx = {
      category: 'budget' as const,
      platform: 'tiktok',
      objective: null,
      industry: null,
    };
    expect(expertiseMatches(e, ctx)).toBe(true);
    expect(expertiseMatches(e, { ...ctx, platform: 'meta' })).toBe(false);
    expect(expertiseMatches({ ...e, enabled: false }, ctx)).toBe(false);
    expect(benchmarkVerdict({ kpi: 'cpl', good: 10, poor: 30 }, 20)).toBe('average');
  });

  it('judges outcomes in the expected direction and learns success rates', () => {
    expect(judgeOutcome('down', 20, 15)).toEqual({ outcome: 'success', changePct: -25 });
    expect(judgeOutcome('down', 20, 24)).toEqual({ outcome: 'failure', changePct: 20 });
    expect(judgeOutcome('up', 2, 2.05).outcome).toBe('inconclusive');
    expect(judgeOutcome('up', null, 3)).toEqual({ outcome: 'inconclusive', changePct: null });
    const map = reliabilityOf([
      { category: 'budget', action: 'shift_budget', outcome: 'success' },
      { category: 'budget', action: 'shift_budget', outcome: 'failure' },
      { category: 'budget', action: 'shift_budget', outcome: 'success' },
      { category: 'budget', action: 'shift_budget', outcome: 'pending' },
    ]);
    expect(map['budget:shift_budget']).toEqual({ success: 2, failure: 1, inconclusive: 0 });
    expect(successRate({ success: 0, failure: 0, inconclusive: 3 })).toBe(0.5);
  });
});

describe('decisionDraftFor', () => {
  const rec = (over: Partial<IntelRecommendation>): IntelRecommendation => ({
    key: 'k',
    category: 'budget',
    action: 'shift_budget',
    subject: null,
    counterpart: null,
    objective: 'lead_generation',
    currency: 'USD',
    shiftPct: 20,
    metric: 'roas',
    score: 50,
    confidence: 'medium',
    mock: false,
    factors: [],
    expertise: [],
    history: null,
    ...over,
  });
  it('maps CRM comparison metrics to a measurable platform KPI and its better direction', () => {
    expect(decisionDraftFor(rec({}))).toMatchObject({ kpi: 'cpl', expected: 'down' });
    expect(decisionDraftFor(rec({ objective: 'sales' }))).toMatchObject({
      kpi: 'roas',
      expected: 'up',
    });
    expect(decisionDraftFor(rec({ metric: 'ctr', category: 'creative' }))).toMatchObject({
      kpi: 'ctr',
      expected: 'up',
    });
    expect(decisionDraftFor(rec({ metric: 'cac', objective: 'sales' })).kpi).toBe('cpa');
  });
});

describe('expertiseFromNote', () => {
  it('turns an advisor note into a tagged rule of thumb and rejects empty notes', () => {
    const e = expertiseFromNote('Snap fatigue', {
      situation: 'Snapchat CTR falls after a week.',
      signals: ['ctr drop', 'frequency > 3'],
      action: 'Rotate creatives every five days.',
      rationale: '',
      platforms: ['snapchat', 'myspace'],
      objectives: ['traffic'],
    });
    expect(e).toMatchObject({
      kind: 'rule_of_thumb',
      title: 'Snap fatigue',
      tags: { platforms: ['snapchat'], objectives: ['traffic'] },
    });
    expect(e?.body).toBe(
      'Situation: Snapchat CTR falls after a week.\nSignals: ctr drop, frequency > 3\nAction: Rotate creatives every five days.',
    );
    expect(expertiseFromNote('x', {})).toBeNull();
  });
});
