import { z } from 'zod';
import { AD_PLATFORMS } from './ads.js';
import { KPIS, OBJECTIVE_PROFILES, OBJECTIVES, type KpiId, type Objective } from './objectives.js';

/** Raw additive metrics (money in micros). Every KPI is derived from these. */
export interface MetricTotals {
  impressions: number;
  reach: number;
  clicks: number;
  landingPageViews: number;
  engagements: number;
  videoViews: number;
  thruplays: number;
  leads: number;
  purchases: number;
  installs: number;
  spendMicros: number;
  revenueMicros: number;
  /** From CRM (Phase 10); absent when the company has no CRM leads. */
  crmLeads?: number;
  qualifiedLeads?: number;
  newCustomers?: number;
}

export const METRIC_KEYS = [
  'impressions',
  'reach',
  'clicks',
  'landingPageViews',
  'engagements',
  'videoViews',
  'thruplays',
  'leads',
  'purchases',
  'installs',
  'spendMicros',
  'revenueMicros',
] as const;

export const emptyTotals = (): MetricTotals => ({
  impressions: 0,
  reach: 0,
  clicks: 0,
  landingPageViews: 0,
  engagements: 0,
  videoViews: 0,
  thruplays: 0,
  leads: 0,
  purchases: 0,
  installs: 0,
  spendMicros: 0,
  revenueMicros: 0,
});

export function addTotals(a: MetricTotals, b: MetricTotals): MetricTotals {
  const out = { ...a };
  for (const k of METRIC_KEYS) out[k] = a[k] + b[k];
  if (a.crmLeads !== undefined || b.crmLeads !== undefined)
    out.crmLeads = (a.crmLeads ?? 0) + (b.crmLeads ?? 0);
  if (a.qualifiedLeads !== undefined || b.qualifiedLeads !== undefined)
    out.qualifiedLeads = (a.qualifiedLeads ?? 0) + (b.qualifiedLeads ?? 0);
  if (a.newCustomers !== undefined || b.newCustomers !== undefined)
    out.newCustomers = (a.newCustomers ?? 0) + (b.newCustomers ?? 0);
  return out;
}

/** null when the ratio is undefined (zero denominator or missing data) — never 0 or Infinity. */
const ratio = (num: number, den: number, scale = 1): number | null =>
  den > 0 ? (num / den) * scale : null;
const major = (micros: number) => micros / 1_000_000;

/** The conversion event that matters for each objective. */
export function conversions(objective: Objective | null, t: MetricTotals): number {
  switch (objective) {
    case 'lead_generation':
      return t.leads;
    case 'sales':
    case 'retargeting':
      return t.purchases;
    case 'app_installs':
      return t.installs;
    default:
      return t.leads + t.purchases + t.installs;
  }
}

/**
 * Objective-aware KPI engine. Currency KPIs are returned in major units of the account currency.
 * `reach` summed over days or campaigns is an upper bound (platforms de-duplicate people), so
 * `frequency` derived from it is a lower bound; both are flagged as approximate.
 */
export function computeKpis(
  t: MetricTotals,
  objective: Objective | null = null,
): Record<KpiId, number | null> {
  const spend = major(t.spendMicros);
  const conv = conversions(objective, t);
  return {
    impressions: t.impressions,
    reach: t.reach,
    frequency: ratio(t.impressions, t.reach),
    cpm: ratio(spend, t.impressions, 1000),
    ad_recall_lift: null, // only from platform brand-lift studies
    clicks: t.clicks,
    ctr: ratio(t.clicks, t.impressions, 100),
    cpc: ratio(spend, t.clicks),
    landing_page_views: t.landingPageViews,
    engagements: t.engagements,
    engagement_rate: ratio(t.engagements, t.impressions, 100),
    cpe: ratio(spend, t.engagements),
    video_views: t.videoViews,
    thruplays: t.thruplays,
    cost_per_thruplay: ratio(spend, t.thruplays),
    view_through_rate: ratio(t.thruplays, t.videoViews, 100),
    leads: t.leads,
    cpl: ratio(spend, t.leads),
    lead_quality_rate:
      t.qualifiedLeads === undefined ? null : ratio(t.qualifiedLeads, t.crmLeads ?? t.leads, 100),
    conversion_rate: ratio(conv, t.clicks, 100),
    purchases: t.purchases,
    revenue: major(t.revenueMicros),
    roas: ratio(t.revenueMicros, t.spendMicros),
    cpa: ratio(spend, t.purchases),
    cac: t.newCustomers === undefined ? null : ratio(spend, t.newCustomers),
    installs: t.installs,
    cpi: ratio(spend, t.installs),
    spend,
  };
}

export const APPROXIMATE_KPIS: readonly KpiId[] = ['reach', 'frequency'];

export interface ScoreItem {
  id: KpiId;
  value: number | null;
  unit: (typeof KPIS)[KpiId]['unit'];
  better: 'higher' | 'lower';
  approximate: boolean;
  /** Relative change vs the comparison period (e.g. 0.12 = +12 %); null when undefined. */
  change: number | null;
  /** Whether the change is an improvement given the KPI direction. */
  improved: boolean | null;
}

export interface Scorecard {
  objective: Objective | null;
  primary: ScoreItem[];
  secondary: ScoreItem[];
  /** KPIs that must not be used to judge this objective (shown as such, never as targets). */
  notUsed: KpiId[];
}

const GENERIC: { primary: KpiId[]; secondary: KpiId[] } = {
  primary: ['spend', 'impressions', 'clicks'],
  secondary: ['ctr', 'cpc', 'cpm'],
};

function item(id: KpiId, cur: Record<KpiId, number | null>, prev?: Record<KpiId, number | null>) {
  const def = KPIS[id];
  const value = cur[id];
  const before = prev?.[id] ?? null;
  const change =
    value === null || before === null || before === 0 ? null : (value - before) / Math.abs(before);
  return {
    id,
    value,
    unit: def.unit,
    better: def.better,
    approximate: APPROXIMATE_KPIS.includes(id),
    change,
    improved: change === null || change === 0 ? null : change > 0 === (def.better === 'higher'),
  } satisfies ScoreItem;
}

/** Scorecard judged by the objective's own KPIs; misleading KPIs are listed, never scored. */
export function scorecard(
  objective: Objective | null,
  totals: MetricTotals,
  previous?: MetricTotals,
): Scorecard {
  const cur = computeKpis(totals, objective);
  const prev = previous ? computeKpis(previous, objective) : undefined;
  const profile = objective ? OBJECTIVE_PROFILES[objective] : null;
  const ids = profile ?? GENERIC;
  return {
    objective,
    primary: ids.primary.map((id) => item(id, cur, prev)),
    secondary: ids.secondary.map((id) => item(id, cur, prev)),
    notUsed: profile ? [...profile.misleading] : [],
  };
}

export const asObjective = (v: string): Objective | null =>
  (OBJECTIVES as readonly string[]).includes(v) ? (v as Objective) : null;

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
export const analyticsQuerySchema = z
  .object({
    from: isoDate,
    to: isoDate,
    platform: z.enum(AD_PLATFORMS).optional(),
    objective: z.enum(OBJECTIVES).optional(),
    compare: z
      .enum(['true', 'false'])
      .default('true')
      .transform((v) => v === 'true'),
  })
  .refine((v) => v.to >= v.from, { error: 'to must be on or after from', path: ['to'] })
  .refine((v) => (Date.parse(v.to) - Date.parse(v.from)) / 86_400_000 <= 366, {
    error: 'At most one year per request',
    path: ['to'],
  });
export type AnalyticsQuery = z.infer<typeof analyticsQuerySchema>;

export interface CampaignPerformance {
  connectionId: string;
  platform: string;
  campaignId: string;
  campaignName: string;
  objective: Objective | null;
  currency: string;
  mock: boolean;
  totals: MetricTotals;
  scorecard: Scorecard;
}

export interface AnalyticsOverview {
  range: { from: string; to: string };
  previousRange: { from: string; to: string } | null;
  currencies: string[];
  mock: boolean;
  /** One scorecard per objective present in the data (plus overall spend totals). */
  byObjective: Scorecard[];
  totals: MetricTotals;
  campaigns: CampaignPerformance[];
  daily: { day: string; spendMicros: number; conversions: number; impressions: number }[];
}

/** Same-length period immediately before `range`. */
export function previousPeriod(range: { from: string; to: string }) {
  const day = 86_400_000;
  const from = Date.parse(`${range.from}T00:00:00Z`);
  const to = Date.parse(`${range.to}T00:00:00Z`);
  const len = to - from + day;
  const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
  return { from: iso(from - len), to: iso(from - day) };
}

const CSV_DANGEROUS = /^[=+\-@\t\r]/;
/** RFC 4180 cell with spreadsheet formula-injection neutralised (OWASP CSV injection). */
export type CsvValue = string | number | boolean | null | undefined;
export function csvCell(v: CsvValue): string {
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : '';
  let s = v === null || v === undefined ? '' : String(v);
  if (CSV_DANGEROUS.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
export const csvRow = (cells: readonly CsvValue[]) => cells.map(csvCell).join(',');

export const reportGenerateSchema = z.strictObject({
  title: z.string().trim().min(2).max(200),
  from: isoDate,
  to: isoDate,
  platform: z.enum(AD_PLATFORMS).optional(),
  objective: z.enum(OBJECTIVES).optional(),
  aiSummary: z.boolean().default(false),
});
export type ReportGenerate = z.infer<typeof reportGenerateSchema>;

export const reportScheduleSchema = z.strictObject({
  title: z.string().trim().min(2).max(200),
  frequency: z.enum(['weekly', 'monthly']),
  platform: z.enum(AD_PLATFORMS).optional(),
  objective: z.enum(OBJECTIVES).optional(),
  aiSummary: z.boolean().default(false),
});
export type ReportScheduleInput = z.infer<typeof reportScheduleSchema>;

export interface ReportSummaryView {
  id: string;
  title: string;
  periodFrom: string;
  periodTo: string;
  filters: { platform?: string; objective?: string };
  mock: boolean;
  summaryMock: boolean;
  scheduled: boolean;
  createdAt: string;
}
export interface ReportView extends ReportSummaryView {
  summary: string;
  snapshot: AnalyticsOverview;
}
export interface ReportScheduleView {
  id: string;
  title: string;
  frequency: 'weekly' | 'monthly';
  filters: { platform?: string; objective?: string };
  aiSummary: boolean;
  active: boolean;
  nextRunAt: string;
  lastRunAt: string | null;
  lastError: string;
}

/** The last complete period before `now` (UTC): Monday–Sunday week, or calendar month. */
export function lastCompletePeriod(frequency: 'weekly' | 'monthly', now: Date) {
  const iso = (d: Date) => d.toISOString().slice(0, 10);
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  if (frequency === 'weekly') {
    const dow = (new Date(today).getUTCDay() + 6) % 7; // Monday = 0
    const thisMonday = today - dow * 86_400_000;
    return {
      from: iso(new Date(thisMonday - 7 * 86_400_000)),
      to: iso(new Date(thisMonday - 86_400_000)),
    };
  }
  const first = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1);
  const prevFirst = Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1);
  return { from: iso(new Date(prevFirst)), to: iso(new Date(first - 86_400_000)) };
}

/** Next run: the following Monday / 1st of next month at 06:00 UTC. */
export function nextRunAt(frequency: 'weekly' | 'monthly', now: Date): Date {
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  if (frequency === 'weekly') {
    const dow = (new Date(today).getUTCDay() + 6) % 7;
    return new Date(today + (7 - dow) * 86_400_000 + 6 * 3_600_000);
  }
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1, 6));
}
