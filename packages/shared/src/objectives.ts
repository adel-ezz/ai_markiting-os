/**
 * Campaign objectives and the KPI catalogue (shared by strategy, analytics and optimization).
 * Performance is judged by the objective: e.g. CPL is meaningless for an awareness campaign.
 */
export const OBJECTIVES = [
  'awareness',
  'reach',
  'traffic',
  'engagement',
  'video_views',
  'lead_generation',
  'sales',
  'app_installs',
  'retargeting',
] as const;
export type Objective = (typeof OBJECTIVES)[number];

export interface KpiDef {
  id: string;
  /** Whether a higher value is better (CTR) or a lower one (CPC). */
  better: 'higher' | 'lower';
  unit: 'currency' | 'percent' | 'count' | 'ratio' | 'seconds';
}

export const KPIS = {
  impressions: { id: 'impressions', better: 'higher', unit: 'count' },
  reach: { id: 'reach', better: 'higher', unit: 'count' },
  frequency: { id: 'frequency', better: 'lower', unit: 'ratio' },
  cpm: { id: 'cpm', better: 'lower', unit: 'currency' },
  ad_recall_lift: { id: 'ad_recall_lift', better: 'higher', unit: 'count' },
  clicks: { id: 'clicks', better: 'higher', unit: 'count' },
  ctr: { id: 'ctr', better: 'higher', unit: 'percent' },
  cpc: { id: 'cpc', better: 'lower', unit: 'currency' },
  landing_page_views: { id: 'landing_page_views', better: 'higher', unit: 'count' },
  engagements: { id: 'engagements', better: 'higher', unit: 'count' },
  engagement_rate: { id: 'engagement_rate', better: 'higher', unit: 'percent' },
  cpe: { id: 'cpe', better: 'lower', unit: 'currency' },
  video_views: { id: 'video_views', better: 'higher', unit: 'count' },
  thruplays: { id: 'thruplays', better: 'higher', unit: 'count' },
  cost_per_thruplay: { id: 'cost_per_thruplay', better: 'lower', unit: 'currency' },
  view_through_rate: { id: 'view_through_rate', better: 'higher', unit: 'percent' },
  leads: { id: 'leads', better: 'higher', unit: 'count' },
  cpl: { id: 'cpl', better: 'lower', unit: 'currency' },
  lead_quality_rate: { id: 'lead_quality_rate', better: 'higher', unit: 'percent' },
  conversion_rate: { id: 'conversion_rate', better: 'higher', unit: 'percent' },
  purchases: { id: 'purchases', better: 'higher', unit: 'count' },
  revenue: { id: 'revenue', better: 'higher', unit: 'currency' },
  roas: { id: 'roas', better: 'higher', unit: 'ratio' },
  cpa: { id: 'cpa', better: 'lower', unit: 'currency' },
  cac: { id: 'cac', better: 'lower', unit: 'currency' },
  installs: { id: 'installs', better: 'higher', unit: 'count' },
  cpi: { id: 'cpi', better: 'lower', unit: 'currency' },
  spend: { id: 'spend', better: 'lower', unit: 'currency' },
} as const satisfies Record<string, KpiDef>;
export type KpiId = keyof typeof KPIS;

export interface ObjectiveProfile {
  primary: readonly KpiId[];
  secondary: readonly KpiId[];
  /** KPIs that must not be used to judge this objective. */
  misleading: readonly KpiId[];
  channels: readonly Channel[];
}

export const CHANNELS = ['meta', 'instagram', 'tiktok', 'snapchat', 'google', 'youtube'] as const;
export type Channel = (typeof CHANNELS)[number];

export const OBJECTIVE_PROFILES: Record<Objective, ObjectiveProfile> = {
  awareness: {
    primary: ['reach', 'cpm', 'frequency'],
    secondary: ['impressions', 'ad_recall_lift', 'video_views'],
    misleading: ['cpl', 'roas', 'cpa', 'conversion_rate'],
    channels: ['meta', 'instagram', 'tiktok', 'snapchat', 'youtube'],
  },
  reach: {
    primary: ['reach', 'cpm', 'frequency'],
    secondary: ['impressions'],
    misleading: ['cpl', 'roas', 'cpa', 'ctr'],
    channels: ['meta', 'instagram', 'snapchat', 'tiktok'],
  },
  traffic: {
    primary: ['clicks', 'ctr', 'cpc'],
    secondary: ['landing_page_views', 'cpm'],
    misleading: ['roas', 'cpl'],
    channels: ['meta', 'google', 'instagram', 'tiktok'],
  },
  engagement: {
    primary: ['engagements', 'engagement_rate', 'cpe'],
    secondary: ['reach', 'ctr'],
    misleading: ['cpl', 'roas', 'cpa'],
    channels: ['instagram', 'tiktok', 'meta', 'snapchat'],
  },
  video_views: {
    primary: ['thruplays', 'cost_per_thruplay', 'view_through_rate'],
    secondary: ['video_views', 'reach', 'cpm'],
    misleading: ['cpl', 'roas', 'cpc'],
    channels: ['tiktok', 'youtube', 'instagram', 'meta', 'snapchat'],
  },
  lead_generation: {
    primary: ['leads', 'cpl', 'lead_quality_rate'],
    secondary: ['conversion_rate', 'ctr', 'cac'],
    misleading: ['reach', 'cpm', 'engagements'],
    channels: ['meta', 'google', 'instagram', 'tiktok'],
  },
  sales: {
    primary: ['roas', 'cpa', 'revenue'],
    secondary: ['purchases', 'conversion_rate', 'cac'],
    misleading: ['reach', 'engagements', 'cpm'],
    channels: ['meta', 'google', 'instagram', 'tiktok'],
  },
  app_installs: {
    primary: ['installs', 'cpi'],
    secondary: ['ctr', 'conversion_rate'],
    misleading: ['reach', 'cpl', 'engagements'],
    channels: ['google', 'meta', 'tiktok', 'snapchat'],
  },
  retargeting: {
    primary: ['conversion_rate', 'cpa', 'roas'],
    secondary: ['frequency', 'ctr', 'revenue'],
    misleading: ['reach', 'impressions'],
    channels: ['meta', 'google', 'instagram'],
  },
};

export function kpisForObjective(objective: Objective): { primary: KpiId[]; secondary: KpiId[] } {
  const p = OBJECTIVE_PROFILES[objective];
  return { primary: [...p.primary], secondary: [...p.secondary] };
}
