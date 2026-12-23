import { describe, expect, it } from 'vitest';
import {
  buildActionPlan,
  DEFAULT_OPERATIONS_SETTINGS as S,
  detectAdFatigue,
  detectAnomalies,
  detectDeterioration,
  monitor,
  operationsSettingsSchema,
  type OpsAd,
  type OpsCampaign,
  type OpsDay,
} from './operations.js';

const day = (i: number) => `2026-12-${String(i + 1).padStart(2, '0')}`;
const days = (n: number, f: (i: number) => Partial<OpsDay>): OpsDay[] =>
  Array.from({ length: n }, (_, i) => ({
    day: day(i),
    spend: 100,
    impressions: 10_000,
    clicks: 200,
    results: 10,
    ...f(i),
  }));
const camp = (d: OpsDay[], over: Partial<OpsCampaign> = {}): OpsCampaign => ({
  platform: 'meta',
  connectionId: 'c1',
  campaignId: 'k1',
  campaignName: 'Leads',
  objective: 'lead_generation',
  currency: 'USD',
  mock: false,
  days: d,
  ...over,
});

describe('detectAnomalies', () => {
  it('is quiet on a steady campaign and needs five baseline days', () => {
    expect(detectAnomalies(camp(days(14, () => ({}))), S)).toEqual([]);
    expect(detectAnomalies(camp(days(4, (i) => (i === 3 ? { spend: 900 } : {}))), S)).toEqual([]);
  });

  it('flags a spend spike against a robust baseline, ignoring one odd baseline day', () => {
    const d = days(14, (i) => (i === 3 ? { spend: 400 } : i === 13 ? { spend: 350 } : {}));
    const [s] = detectAnomalies(camp(d), S);
    expect(s).toMatchObject({
      kind: 'spend_spike',
      severity: 'critical',
      metric: 'spend',
      value: 350,
      baseline: 100,
      changePct: 250,
      day: '2026-12-14',
    });
  });

  it('flags zero results after steady results as critical, and cost spikes', () => {
    const zero = detectAnomalies(camp(days(10, (i) => (i === 9 ? { results: 0 } : {}))), S);
    expect(zero.map((s) => [s.kind, s.severity])).toEqual([['results_drop', 'critical']]);
    const costly = detectAnomalies(camp(days(10, (i) => (i === 9 ? { results: 5 } : {}))), S);
    expect(costly[0]).toMatchObject({
      kind: 'cost_spike',
      value: 20,
      baseline: 10,
      changePct: 100,
    });
  });

  it('flags a CTR drop and stopped delivery; skips cost checks for attention objectives', () => {
    const ctr = detectAnomalies(camp(days(10, (i) => (i === 9 ? { clicks: 60 } : {}))), S);
    expect(ctr[0]).toMatchObject({ kind: 'ctr_drop', value: 0.6, baseline: 2, currency: null });
    const stopped = detectAnomalies(
      camp(
        days(10, (i) => (i === 9 ? { spend: 0, results: 0, impressions: 0, clicks: 0 } : {})),
        { objective: 'reach' },
      ),
      S,
    );
    expect(stopped.map((s) => s.kind)).toEqual(['delivery_stopped']);
  });
});

describe('detectDeterioration', () => {
  it('compares the last 7 days with the 7 before on the objective KPI', () => {
    const worse = camp(days(14, (i) => (i >= 7 ? { results: 7 } : {})));
    expect(detectDeterioration(worse, S)).toMatchObject({
      kind: 'deterioration',
      severity: 'warning',
      metric: 'cost_per_result',
      value: 14.29,
      baseline: 10,
    });
    expect(detectDeterioration(camp(days(14, () => ({}))), S)).toBeNull();
    const traffic = camp(
      days(14, (i) => (i >= 7 ? { clicks: 80 } : {})),
      { objective: 'traffic' },
    );
    expect(detectDeterioration(traffic, S)).toMatchObject({ metric: 'cpc', severity: 'critical' });
    expect(detectDeterioration(camp(days(13, () => ({}))), S)).toBeNull();
  });
});

describe('detectAdFatigue', () => {
  const ad = (d: OpsDay[]): OpsAd => ({
    platform: 'tiktok',
    connectionId: 'c2',
    campaignId: 'k2',
    campaignName: 'Video',
    adId: 'a1',
    adName: 'Hook A',
    mock: true,
    days: d,
  });
  it('flags an ad whose CTR fell by the threshold with enough impressions in both halves', () => {
    const tired = ad(days(10, (i) => ({ clicks: i < 5 ? 200 : 100, impressions: 1000 })));
    expect(detectAdFatigue(tired, S)).toMatchObject({
      kind: 'creative_fatigue',
      adId: 'a1',
      value: 10,
      baseline: 20,
      changePct: -50,
      mock: true,
    });
    expect(detectAdFatigue(ad(days(10, () => ({ impressions: 1000 }))), S)).toBeNull();
    expect(
      detectAdFatigue(ad(days(10, (i) => ({ clicks: i < 5 ? 20 : 5, impressions: 150 }))), S),
    ).toBeNull();
  });
});

describe('buildActionPlan', () => {
  it('orders critical items first, groups signals per subject and adds open work', () => {
    const signals = monitor(
      [
        camp(days(14, (i) => (i === 13 ? { spend: 400, results: 0 } : {}))),
        camp(
          days(14, (i) => (i >= 7 ? { results: 7 } : {})),
          { campaignId: 'k3', campaignName: 'Slow' },
        ),
      ],
      [],
      S,
    );
    // The spiking day also drags its week: deterioration (critical) on "Leads" as well.
    expect(signals.map((s) => [s.kind, s.severity, s.campaignName])).toEqual([
      ['deterioration', 'critical', 'Leads'],
      ['results_drop', 'critical', 'Leads'],
      ['spend_spike', 'critical', 'Leads'],
      ['deterioration', 'warning', 'Slow'],
    ]);
    const plan = buildActionPlan(signals, {
      emergencyStop: true,
      pendingApprovals: 2,
      openRecommendations: 0,
      decisionsDue: 1,
    });
    expect(plan.map((p) => [p.priority, p.action, p.campaignName, p.count])).toEqual([
      [1, 'stop_emergency_review', null, null],
      [1, 'check_spend_spike', 'Leads', null],
      [1, 'check_tracking', 'Leads', null],
      [1, 'review_trend', 'Leads', null],
      [2, 'review_trend', 'Slow', null],
      [2, 'review_approvals', null, 2],
      [3, 'judge_decisions', null, 1],
    ]);
    expect(plan.find((p) => p.action === 'review_trend')?.requires).toBe('approval');
  });
  it('validates settings with defaults', () => {
    expect(operationsSettingsSchema.parse({})).toEqual(S);
    expect(operationsSettingsSchema.safeParse({ ctrDropPct: 99 }).success).toBe(false);
  });
});
