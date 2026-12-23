import { describe, expect, it } from 'vitest';
import { explainIntelAction, explainRuleAction } from './explain.js';
import { buildActionPlan, type OpsSignal } from './operations.js';

describe('recommendation explanations', () => {
  it('rule actions: money at stake only with a currency; common risks added', () => {
    const base = { actionPercent: 20, spend: 500, confidence: 'high' as const, mock: false };
    expect(explainRuleAction({ ...base, action: 'pause', currency: 'USD' }).impact).toEqual({
      kind: 'reduce_waste',
      amount: 500,
      currency: 'USD',
    });
    expect(
      explainRuleAction({ ...base, action: 'decrease_budget', currency: 'USD' }).impact.amount,
    ).toBe(100);
    expect(explainRuleAction({ ...base, action: 'pause', currency: null }).impact.amount).toBe(
      null,
    );
    const low = explainRuleAction({
      ...base,
      action: 'increase_budget',
      currency: null,
      confidence: 'low',
      mock: true,
    });
    expect(low.risks).toEqual([
      'learning_reset',
      'diminishing_returns',
      'small_sample',
      'synthetic_data',
    ]);
  });

  it('intel actions: CRM factors add the attribution risk; unknown actions fall back to learn', () => {
    const r = { confidence: 'medium' as const, mock: false, currency: 'EUR' };
    expect(explainIntelAction({ ...r, action: 'fix_lead_quality', usesCrm: true }).risks).toEqual([
      'volume_loss',
      'attribution_gap',
    ]);
    expect(explainIntelAction({ ...r, action: 'whatever', usesCrm: false })).toEqual({
      impact: { kind: 'learn', amount: null, currency: 'EUR' },
      risks: [],
    });
  });

  it('plan items carry confidence, impact (spend over baseline) and risks', () => {
    const sg: OpsSignal = {
      id: 's1',
      kind: 'spend_spike',
      severity: 'critical',
      platform: 'meta',
      connectionId: 'c',
      campaignId: 'k',
      campaignName: 'K',
      adId: null,
      adName: null,
      day: '2026-01-10',
      metric: 'spend',
      value: 500,
      baseline: 100,
      changePct: 400,
      currency: 'USD',
      mock: true,
    };
    const [item] = buildActionPlan([sg], {
      emergencyStop: false,
      pendingApprovals: 0,
      openRecommendations: 0,
      decisionsDue: 0,
    });
    expect(item?.confidence).toBe('high');
    expect(item?.impact).toEqual({ kind: 'protect_budget', amount: 400, currency: 'USD' });
    expect(item?.risks).toEqual(['volume_loss', 'tracking_fault', 'synthetic_data']);
  });
});
