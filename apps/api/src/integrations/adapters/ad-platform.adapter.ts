import type { AdPlatform } from '@amos/shared';

export interface TokenSet {
  accessToken: string;
  refreshToken?: string;
  expiresInSec?: number;
  scopes: string[];
}

export interface AdAccount {
  id: string;
  name: string;
  currency: string;
}

export interface InsightRecord {
  campaignId: string;
  campaignName: string;
  objective: string;
  day: string;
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

/** Daily insights for one ad set (audience), used for audience analysis (Phase 17). */
export interface AdSetInsightRecord extends InsightRecord {
  adSetId: string;
  adSetName: string;
}

/** Daily insights for one ad (creative-level fatigue, Phase 22). */
export interface AdLevelInsightRecord extends AdSetInsightRecord {
  adId: string;
  adName: string;
}

export type EntityLevel = 'campaign' | 'ad_set' | 'ad';
export type EntityStatus = 'active' | 'paused' | 'deleted' | 'other';

/** One node of an ad account's structure (campaign → ad set/ad group/ad squad → ad). */
export interface StructureEntity {
  level: EntityLevel;
  id: string;
  parentId: string | null;
  name: string;
  status: EntityStatus;
  /** Daily budget in micros of the account currency, when set at this level. */
  dailyBudgetMicros: number | null;
  objective: string | null;
}

export const OPTIMIZATION_GOALS = [
  'reach',
  'link_clicks',
  'leads',
  'conversions',
  'video_views',
  'app_installs',
] as const;
export type OptimizationGoal = (typeof OPTIMIZATION_GOALS)[number];

export interface AdSetSpec {
  campaignId: string;
  name: string;
  /** Platforms with campaign-level budgets ignore this; others require it. */
  dailyBudgetMicros: number;
  optimizationGoal: OptimizationGoal;
  /** ISO 3166-1 alpha-2 codes. */
  countries: string[];
  ageMin: number;
  ageMax: number;
  /** ISO timestamp; platforms that require a start time use "now" when absent. */
  startTime?: string;
}

export interface MediaUpload {
  fileName: string;
  mimeType: 'image/png' | 'image/jpeg';
  bytes: Buffer;
}

export const CALLS_TO_ACTION = [
  'LEARN_MORE',
  'SIGN_UP',
  'SHOP_NOW',
  'CONTACT_US',
  'DOWNLOAD',
] as const;
export type CallToAction = (typeof CALLS_TO_ACTION)[number];

export interface AdSpec {
  adSetId: string;
  name: string;
  /** Reference returned by `uploadMedia`. */
  mediaRef: string;
  headline: string;
  primaryText: string;
  linkUrl: string;
  callToAction: CallToAction;
  /** Platform identity the ad runs as (Meta Page id, Snapchat public profile id, TikTok identity). */
  identityId?: string;
  /** Google responsive ads (other platforms ignore these). */
  extraHeadlines?: string[];
  descriptions?: string[];
  longHeadline?: string;
  businessName?: string;
  squareMediaRef?: string;
}

export interface LeadRecord {
  externalId: string;
  createdAt: string;
  campaignId: string | null;
  adId: string | null;
  formId: string | null;
  /** Form answers keyed by field name (email, full_name, phone_number, …). */
  fields: Record<string, string>;
}

export interface AdapterCapabilities {
  leads: boolean;
  /** Where daily budgets live on this platform for campaigns created by the system. */
  budgetLevel: 'campaign' | 'ad_set';
  /** Ads need a platform identity (page/profile) configured on the connection. */
  requiresIdentity: boolean;
}

/**
 * Provider-neutral ad-platform contract (ADR-0017). OAuth uses the authorization-code flow with
 * PKCE (S256) and a single-use state. All writes create
 * entities PAUSED or change status/budget, and the service calls them only from an approved
 * approval request (or the campaign launch flow under the spend guard).
 */
export interface AdPlatformAdapter {
  readonly platform: AdPlatform;
  readonly mode: 'mock' | 'live';
  /** Refresh tokens this many seconds before expiry (default 60). */
  readonly refreshBeforeSec?: number;
  authorizeUrl(p: { state: string; codeChallenge: string; redirectUri: string }): string;
  exchangeCode(p: { code: string; codeVerifier: string; redirectUri: string }): Promise<TokenSet>;
  refresh(refreshToken: string): Promise<TokenSet>;
  accounts(accessToken: string): Promise<AdAccount[]>;
  insights(
    accessToken: string,
    accountId: string,
    range: { from: string; to: string },
  ): Promise<InsightRecord[]>;
  readonly capabilities: AdapterCapabilities;
  setStatus(
    accessToken: string,
    accountId: string,
    ref: { level: EntityLevel; id: string },
    status: 'paused' | 'active',
  ): Promise<{ applied: boolean }>;
  setDailyBudget(
    accessToken: string,
    accountId: string,
    campaignId: string,
    amountMicros: number,
  ): Promise<{ applied: boolean }>;
  /** Creates a campaign in the PAUSED state; activation is a separate, guarded call. */
  createCampaign(
    accessToken: string,
    accountId: string,
    spec: { name: string; objective: string; dailyBudgetMicros: number },
  ): Promise<{ externalId: string }>;
  /** Campaigns, ad sets and ads with status and budgets (read-only). */
  structure(accessToken: string, accountId: string): Promise<StructureEntity[]>;
  /** Creates an ad set in the PAUSED state. */
  createAdSet(
    accessToken: string,
    accountId: string,
    spec: AdSetSpec,
  ): Promise<{ externalId: string }>;
  /** Uploads an image to the account's media library; returns a reference for `createAd`. */
  uploadMedia(
    accessToken: string,
    accountId: string,
    media: MediaUpload,
  ): Promise<{ mediaRef: string }>;
  /** Creates the creative and the ad in the PAUSED state. */
  createAd(accessToken: string, accountId: string, spec: AdSpec): Promise<{ externalId: string }>;
  /** Daily insights per ad set; optional (platforms without it skip audience analysis). */
  adSetInsights?(
    accessToken: string,
    accountId: string,
    range: { from: string; to: string },
  ): Promise<AdSetInsightRecord[]>;
  /** Daily insights per ad; optional (platforms without it skip ad-level fatigue). */
  adInsights?(
    accessToken: string,
    accountId: string,
    range: { from: string; to: string },
  ): Promise<AdLevelInsightRecord[]>;
  /**
   * Push-based lead delivery (Snapchat): registers `webhookUrl` for every lead form of the
   * account and returns the platform's HMAC signing secret. Only for platforms whose leads cannot
   * be pulled.
   */
  subscribeLeadWebhook?(
    accessToken: string,
    accountId: string,
    webhookUrl: string,
  ): Promise<{ forms: number; secret: string }>;

  /** Lead-form submissions since a time (only when `capabilities.leads`). */
  leads(accessToken: string, accountId: string, since: Date): Promise<LeadRecord[]>;
}
