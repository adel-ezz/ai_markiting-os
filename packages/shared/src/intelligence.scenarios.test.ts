/**
 * Phase 23 recommendation-accuracy validation. SYNTHETIC, LABELLED scenarios (not real campaign
 * results): each encodes a situation with a known correct answer from media-buying practice and
 * checks the engine reaches it. Passing proves the logic follows the stated rules on these cases;
 * it does not prove real-world performance, which needs real campaign data.
 */
import { describe, expect, it } from 'vitest';
import { computeKpis, emptyTotals, type MetricTotals } from './analytics.js';
import { emptyFunnel, funnelRates, type FunnelCounts } from './crm.js';
import {
  buildRecommendations,
  economics,
  type IntelCampaign,
  type IntelInput,
  type IntelRecommendation,
} from './intelligence.js';
import { DEFAULT_MEDIA_BUYING_TARGETS } from './media-buying.js';

const M = 1_000_000;
const totals = (o: Partial<MetricTotals>): MetricTotals => ({ ...emptyTotals(), ...o });
const funnel = (o: Partial<FunnelCounts>): FunnelCounts => ({ ...emptyFunnel(), ...o });
const camp = (o: Partial<IntelCampaign> & { campaignId: string }): IntelCampaign => ({
  platform: 'meta',
  campaignName: o.campaignId,
  objective: 'lead_generation',
  currency: 'USD',
  mock: false,
  dailyBudgetMicros: 100 * M,
  totals: totals({}),
  crm: null,
  fatigue: null,
  audiences: [],
  ...o,
});
const run = (campaigns: IntelCampaign[], o: Partial<IntelInput> = {}) =>
  buildRecommendations({
    campaigns,
    targets: DEFAULT_MEDIA_BUYING_TARGETS,
    grossMarginPct: null,
    industry: null,
    expertise: [],
    reliability: {},
    ...o,
  });

interface Scenario {
  industry: string;
  name: string;
  campaigns: IntelCampaign[];
  /** The correct answer: [action, subject, counterpart?] that must be recommended. */
  expect: [string, string, string?] | null;
  /** Actions that would be wrong here. */
  forbid?: { action: string; subject?: string }[];
}

const SCENARIOS: Scenario[] = [
  {
    industry: 'Aesthetic clinic',
    name: 'cheap leads that never attend vs costlier leads that buy',
    campaigns: [
      camp({
        campaignId: 'cheap',
        totals: totals({ spendMicros: 3000 * M, impressions: 300_000, clicks: 6000, leads: 300 }),
        crm: funnel({
          leads: 300,
          qualified: 15,
          booked: 10,
          attended: 6,
          won: 1,
          wonValueMicros: 400 * M,
        }),
      }),
      camp({
        campaignId: 'quality',
        totals: totals({ spendMicros: 3000 * M, impressions: 120_000, clicks: 2400, leads: 60 }),
        crm: funnel({
          leads: 60,
          qualified: 40,
          booked: 30,
          attended: 24,
          won: 12,
          wonValueMicros: 18_000 * M,
        }),
      }),
    ],
    expect: ['shift_budget', 'cheap', 'quality'],
    forbid: [{ action: 'shift_budget', subject: 'quality' }],
  },
  {
    industry: 'E-commerce',
    name: 'platform-reported ROAS decides, not cost per purchase alone',
    campaigns: [
      camp({
        campaignId: 'low-roas',
        objective: 'sales',
        totals: totals({
          spendMicros: 2000 * M,
          impressions: 200_000,
          clicks: 4000,
          purchases: 40,
          revenueMicros: 1600 * M,
        }),
      }),
      camp({
        campaignId: 'high-roas',
        objective: 'sales',
        totals: totals({
          spendMicros: 2000 * M,
          impressions: 150_000,
          clicks: 3000,
          purchases: 30,
          revenueMicros: 9000 * M,
        }),
      }),
    ],
    expect: ['shift_budget', 'low-roas', 'high-roas'],
  },
  {
    industry: 'Real estate',
    name: 'few expensive leads that close high-value deals',
    campaigns: [
      camp({
        campaignId: 'volume',
        totals: totals({ spendMicros: 5000 * M, impressions: 400_000, clicks: 8000, leads: 500 }),
        crm: funnel({
          leads: 500,
          qualified: 20,
          booked: 8,
          attended: 5,
          won: 0,
          wonValueMicros: 0,
        }),
      }),
      camp({
        campaignId: 'premium',
        totals: totals({ spendMicros: 5000 * M, impressions: 100_000, clicks: 1500, leads: 50 }),
        crm: funnel({
          leads: 50,
          qualified: 35,
          booked: 20,
          attended: 15,
          won: 3,
          wonValueMicros: 900_000 * M,
        }),
      }),
    ],
    expect: ['shift_budget', 'volume', 'premium'],
    forbid: [{ action: 'shift_budget', subject: 'premium' }],
  },
  {
    industry: 'Mobile application',
    name: 'cost per install compares install campaigns',
    campaigns: [
      camp({
        campaignId: 'cpi-high',
        objective: 'app_installs',
        totals: totals({
          spendMicros: 3000 * M,
          impressions: 300_000,
          clicks: 6000,
          installs: 300,
        }),
      }),
      camp({
        campaignId: 'cpi-low',
        objective: 'app_installs',
        totals: totals({
          spendMicros: 3000 * M,
          impressions: 300_000,
          clicks: 9000,
          installs: 1500,
        }),
      }),
    ],
    expect: ['shift_budget', 'cpi-high', 'cpi-low'],
  },
  {
    industry: 'Restaurant',
    name: 'awareness campaigns are never judged by leads or ROAS',
    campaigns: [
      camp({
        campaignId: 'reach-a',
        objective: 'awareness',
        totals: totals({ spendMicros: 1000 * M, impressions: 500_000, reach: 200_000 }),
      }),
      camp({
        campaignId: 'reach-b',
        objective: 'awareness',
        totals: totals({ spendMicros: 1000 * M, impressions: 100_000, reach: 50_000 }),
      }),
    ],
    expect: null,
    forbid: [{ action: 'fix_lead_quality' }, { action: 'shift_platform' }],
  },
  {
    industry: 'B2B services',
    name: 'too little data: no budget move on a small sample',
    campaigns: [
      camp({
        campaignId: 'tiny-a',
        totals: totals({ spendMicros: 20 * M, impressions: 2000, clicks: 20, leads: 2 }),
      }),
      camp({
        campaignId: 'tiny-b',
        totals: totals({ spendMicros: 20 * M, impressions: 2000, clicks: 30, leads: 6 }),
      }),
    ],
    expect: null,
    forbid: [{ action: 'shift_budget' }],
  },
  {
    industry: 'Education',
    name: 'fatigued creative with rising frequency',
    campaigns: [
      camp({
        campaignId: 'tired',
        totals: totals({ spendMicros: 2000 * M, impressions: 200_000, clicks: 1500, leads: 100 }),
        fatigue: {
          ctrFirst: 1.2,
          ctrSecond: 0.6,
          ctrDropPct: 50,
          frequencyFirst: 2.1,
          frequencySecond: 4.2,
          frequencyHigh: true,
        },
      }),
    ],
    expect: ['refresh_creative', 'tired'],
  },
];

const hit = (
  recs: IntelRecommendation[],
  [action, subject, counterpart]: [string, string, string?],
) =>
  recs.some(
    (r) =>
      r.action === action &&
      r.subject?.campaignId === subject &&
      (counterpart === undefined || r.counterpart?.campaignId === counterpart),
  );

describe('recommendation accuracy on labelled synthetic scenarios', () => {
  const results = SCENARIOS.map((s) => {
    const recs = run(s.campaigns);
    const expected = s.expect === null || hit(recs, s.expect);
    const forbidden = (s.forbid ?? []).filter((f) =>
      recs.some(
        (r) => r.action === f.action && (!f.subject || r.subject?.campaignId === f.subject),
      ),
    );
    return { s, recs, ok: expected && forbidden.length === 0 };
  });

  for (const r of results)
    it(`${r.s.industry}: ${r.s.name}`, () => {
      expect(
        r.ok,
        JSON.stringify(
          r.recs.map((x) => [x.action, x.subject?.campaignId, x.counterpart?.campaignId, x.metric]),
        ),
      ).toBe(true);
    });

  it('every scenario is explained and none uses CPL alone for a conversion decision', () => {
    for (const r of results)
      for (const rec of r.recs) {
        expect(rec.factors.length).toBeGreaterThan(0);
        if (rec.action === 'shift_budget' && rec.objective !== 'app_installs')
          expect(['roas', 'cpa', 'cac', 'costPerQualified', 'costPerAttendance', 'poas']).toContain(
            rec.metric,
          );
      }
  });
});

describe('metric coverage for evaluation', () => {
  it('computes every platform KPI the evaluation uses', () => {
    const k = computeKpis(
      totals({
        impressions: 100_000,
        reach: 40_000,
        clicks: 2000,
        leads: 100,
        purchases: 20,
        installs: 50,
        spendMicros: 1000 * M,
        revenueMicros: 4000 * M,
      }),
    );
    expect(k).toMatchObject({
      cpm: 10,
      cpc: 0.5,
      ctr: 2,
      cpl: 10,
      cpa: 50,
      cpi: 20,
      frequency: 2.5,
      roas: 4,
    });
    // Results (leads + purchases + installs) per click.
    expect(k.conversion_rate).toBeCloseTo(8.5, 5);
  });

  it('computes funnel, revenue and profitability from CRM outcomes', () => {
    const f = funnel({
      leads: 100,
      qualified: 40,
      booked: 30,
      attended: 20,
      won: 10,
      wonValueMicros: 5000 * M,
    });
    expect(funnelRates(f, 1000 * M)).toMatchObject({
      leadQualityRate: 40,
      bookingRate: 30,
      showRate: 66.67,
      closeRate: 25,
      costPerAttendanceMicros: 50 * M,
      leadToCustomerRate: 10,
      cacMicros: 100 * M,
      crmRoas: 5,
    });
    expect(economics(totals({ spendMicros: 1000 * M, leads: 100 }), f, 40)).toMatchObject({
      revenue: 5000,
      roas: 5,
      cac: 100,
      grossProfit: 1000,
      poas: 1,
    });
  });
});
