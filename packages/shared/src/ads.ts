import { z } from 'zod';

export const AD_PLATFORMS = ['meta', 'tiktok', 'snapchat', 'google'] as const;
export type AdPlatform = (typeof AD_PLATFORMS)[number];

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
const DAY = 86_400_000;

export const insightsRangeSchema = z
  .strictObject({ from: isoDate, to: isoDate })
  .refine((v) => v.to >= v.from, { error: 'to must be on or after from', path: ['to'] })
  .refine((v) => (Date.parse(v.to) - Date.parse(v.from)) / DAY <= 92, {
    error: 'At most 93 days per request',
    path: ['to'],
  });
export type InsightsRange = z.infer<typeof insightsRangeSchema>;

export const insightsQuerySchema = z.object({
  from: isoDate,
  to: isoDate,
  platform: z.enum(AD_PLATFORMS).optional(),
});

/** Platform write operations. Always executed through the approval workflow (never directly). */
export const adActionSchema = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('set_status'),
    campaignId: z.string().trim().min(1).max(100),
    status: z.enum(['paused', 'active']),
    /** Defaults to campaign. */
    level: z.enum(['campaign', 'ad_set', 'ad']).optional(),
  }),
  z.strictObject({
    action: z.literal('set_daily_budget'),
    campaignId: z.string().trim().min(1).max(100),
    /** Major currency units (e.g. 25.5 = 25.50). */
    dailyBudget: z.number().positive().max(1_000_000),
  }),
]);
export type AdAction = z.infer<typeof adActionSchema>;

export interface AdConnectionView {
  id: string;
  platform: AdPlatform;
  mode: 'mock' | 'live';
  status: 'active' | 'revoked' | 'error';
  accountId: string;
  accountName: string;
  currency: string;
  scopes: string[];
  tokenExpiresAt: string | null;
  lastSyncAt: string | null;
  lastError: string;
  identityId: string;
  autoSync: boolean;
  lastLeadSyncAt: string | null;
  /** Account-level daily budget cap in the account's currency; null = company limit only. */
  maxDailyBudget: number | null;
  createdAt: string;
}

export interface AdInsightRow {
  connectionId: string;
  platform: string;
  mock: boolean;
  campaignId: string;
  campaignName: string;
  objective: string;
  day: string;
  currency: string;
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
}

/** Platform-admin configuration of a platform's developer app (ADR-0028). Secrets are write-only. */
export const adAppInputSchema = z.strictObject({
  enabled: z.boolean(),
  clientId: z.string().trim().min(1).max(200),
  /** Omit to keep the stored secret. */
  clientSecret: z.string().trim().min(8).max(500).optional(),
  apiVersion: z
    .string()
    .trim()
    .regex(/^v\d{1,2}(\.\d)?$/, 'For example v24.0, v1.3, v1 or v26'),
  /** Google Ads only. Omit to keep the stored token. */
  developerToken: z.string().trim().min(8).max(200).optional(),
  /** Google Ads manager account id (digits, dashes allowed). */
  loginCustomerId: z
    .string()
    .trim()
    .regex(/^(\d{3}-?\d{3}-?\d{4})?$/, 'Use 123-456-7890')
    .optional(),
});
export type AdAppInput = z.infer<typeof adAppInputSchema>;

export interface AdAppView {
  platform: AdPlatform;
  configured: boolean;
  enabled: boolean;
  clientId: string;
  apiVersion: string;
  defaultApiVersion: string;
  loginCustomerId: string;
  hasClientSecret: boolean;
  hasDeveloperToken: boolean;
  updatedAt: string | null;
  /** What the adapter supports in live mode. */
  capabilities: { leads: boolean; createAdSet: boolean; createAd: boolean; budgetLevel: string };
}

export const ENTITY_LEVELS = ['campaign', 'ad_set', 'ad'] as const;
export type EntityLevel = (typeof ENTITY_LEVELS)[number];

export interface AdEntityView {
  level: EntityLevel;
  id: string;
  parentId: string | null;
  name: string;
  status: 'active' | 'paused' | 'deleted' | 'other';
  dailyBudget: number | null;
  objective: string | null;
}

export const connectionSettingsSchema = z.strictObject({
  identityId: z
    .string()
    .trim()
    .max(100)
    .regex(/^[A-Za-z0-9_-]*$/, 'Letters, digits, - and _ only')
    .optional(),
  autoSync: z.boolean().optional(),
});
export type ConnectionSettings = z.infer<typeof connectionSettingsSchema>;

/** Account-level spend limit (Phase 22). Requires the spend-approval permission. */
export const accountLimitsSchema = z.strictObject({
  maxDailyBudget: z.number().positive().max(1_000_000).nullable(),
});
export type AccountLimits = z.infer<typeof accountLimitsSchema>;

const countries = z
  .array(z.string().regex(/^[A-Z]{2}$/, 'ISO country code, e.g. SA'))
  .min(1)
  .max(25);

/** Create an ad set (ad group / ad squad) — always PAUSED, through approval. */
export const adSetCreateSchema = z
  .strictObject({
    campaignId: z.string().trim().min(1).max(100),
    name: z.string().trim().min(1).max(200),
    dailyBudget: z.number().positive().max(1_000_000),
    optimizationGoal: z.enum([
      'reach',
      'link_clicks',
      'leads',
      'conversions',
      'video_views',
      'app_installs',
    ]),
    countries,
    ageMin: z.number().int().min(13).max(65).default(18),
    ageMax: z.number().int().min(13).max(65).default(65),
  })
  .refine((v) => v.ageMax >= v.ageMin, { error: 'ageMax must be ≥ ageMin', path: ['ageMax'] });
export type AdSetCreate = z.infer<typeof adSetCreateSchema>;

/**
 * Create an ad from an APPROVED creative (QC-gated) that has an image — always PAUSED, through
 * approval. The primary text defaults to the creative's copy.
 */
export const adCreateSchema = z.strictObject({
  adSetId: z.string().trim().min(1).max(100),
  name: z.string().trim().min(1).max(200),
  creativeId: z.uuid(),
  headline: z.string().trim().min(1).max(100),
  primaryText: z.string().trim().min(1).max(1000).optional(),
  linkUrl: z.url({ protocol: /^https$/ }).max(2000),
  callToAction: z.enum(['LEARN_MORE', 'SIGN_UP', 'SHOP_NOW', 'CONTACT_US', 'DOWNLOAD']),
  /** Google responsive ads: more headlines (with `headline`, 3-15 for search, 1-5 for display). */
  headlines: z.array(z.string().trim().min(1).max(100)).max(14).optional(),
  /** Google responsive ads: descriptions (2-4 for search, 1-5 for display). */
  descriptions: z.array(z.string().trim().min(1).max(1000)).min(1).max(5).optional(),
  /** Google responsive display ads: required long headline (max 90) and business name (max 25). */
  longHeadline: z.string().trim().min(1).max(90).optional(),
  businessName: z.string().trim().min(1).max(25).optional(),
  /** Google responsive display ads: an approved square (1:1) creative besides the 1.91:1 one. */
  squareCreativeId: z.uuid().optional(),
});
export type AdCreate = z.infer<typeof adCreateSchema>;

/** A platform change applied through an approval, with the state before it (Phase 22). */
export interface AdChangeView {
  id: string;
  connectionId: string;
  platform: AdPlatform;
  mock: boolean;
  level: 'campaign' | 'ad_set' | 'ad';
  entityId: string;
  entityName: string;
  change: { status?: 'paused' | 'active'; dailyBudget?: number };
  before: { status?: string; dailyBudget?: number | null } | null;
  applied: boolean;
  approvalId: string | null;
  rollbackOf: string | null;
  /** Status of the rollback request, when one was made. */
  rollback: { approvalId: string; status: string } | null;
  /** The action a rollback would request, or why it cannot. */
  reverse: AdAction | { unavailable: 'before_unknown' | 'not_applied' | 'is_rollback' };
  createdAt: string;
}

/** The action that undoes a change, from the state recorded before it. */
export function reverseOf(c: {
  level: 'campaign' | 'ad_set' | 'ad';
  entityId: string;
  change: { status?: 'paused' | 'active'; dailyBudget?: number };
  before: { status?: string; dailyBudget?: number | null } | null;
  applied: boolean;
  rollbackOf: string | null;
}): AdChangeView['reverse'] {
  if (!c.applied) return { unavailable: 'not_applied' };
  if (c.rollbackOf) return { unavailable: 'is_rollback' };
  if (c.change.status) {
    const prev = c.before?.status;
    const status =
      prev === 'paused' || prev === 'active'
        ? prev
        : c.change.status === 'paused'
          ? 'active'
          : 'paused';
    return {
      action: 'set_status',
      campaignId: c.entityId,
      status,
      ...(c.level !== 'campaign' ? { level: c.level } : {}),
    };
  }
  const budget = c.before?.dailyBudget;
  if (typeof budget !== 'number' || budget <= 0) return { unavailable: 'before_unknown' };
  return { action: 'set_daily_budget', campaignId: c.entityId, dailyBudget: budget };
}
