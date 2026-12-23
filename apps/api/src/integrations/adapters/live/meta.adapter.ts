import { AdApiError, AdHttp, int, toMicros, type ErrorClassifier } from '../../http/ad-http.js';
import type {
  AdAccount,
  AdapterCapabilities,
  AdPlatformAdapter,
  AdSetSpec,
  AdSpec,
  EntityLevel,
  EntityStatus,
  AdSetInsightRecord,
  AdLevelInsightRecord,
  InsightRecord,
  LeadRecord,
  MediaUpload,
  OptimizationGoal,
  StructureEntity,
  TokenSet,
} from '../ad-platform.adapter.js';
import {
  arr,
  microsToMinor,
  minorToMicros,
  pick,
  requireString,
  str,
  type AdAppConfig,
  type LiveAdapterDeps,
} from './common.js';

export const META_HOSTS = ['graph.facebook.com'] as const;
export const META_SCOPES = [
  'ads_management',
  'ads_read',
  'business_management',
  'leads_retrieval',
  'pages_show_list',
  'pages_read_engagement',
];

const OBJECTIVE_TO_META: Record<string, string> = {
  awareness: 'OUTCOME_AWARENESS',
  reach: 'OUTCOME_AWARENESS',
  traffic: 'OUTCOME_TRAFFIC',
  engagement: 'OUTCOME_ENGAGEMENT',
  video_views: 'OUTCOME_ENGAGEMENT',
  lead_generation: 'OUTCOME_LEADS',
  sales: 'OUTCOME_SALES',
  retargeting: 'OUTCOME_SALES',
  app_installs: 'OUTCOME_APP_PROMOTION',
};
const META_TO_OBJECTIVE: Record<string, string> = {
  OUTCOME_AWARENESS: 'awareness',
  OUTCOME_TRAFFIC: 'traffic',
  OUTCOME_ENGAGEMENT: 'engagement',
  OUTCOME_LEADS: 'lead_generation',
  OUTCOME_SALES: 'sales',
  OUTCOME_APP_PROMOTION: 'app_installs',
  // Legacy objectives still returned for older campaigns.
  BRAND_AWARENESS: 'awareness',
  REACH: 'reach',
  LINK_CLICKS: 'traffic',
  POST_ENGAGEMENT: 'engagement',
  VIDEO_VIEWS: 'video_views',
  LEAD_GENERATION: 'lead_generation',
  CONVERSIONS: 'sales',
  APP_INSTALLS: 'app_installs',
};
const GOAL_TO_META: Record<OptimizationGoal, string> = {
  reach: 'REACH',
  link_clicks: 'LINK_CLICKS',
  leads: 'LEAD_GENERATION',
  conversions: 'OFFSITE_CONVERSIONS',
  video_views: 'THRUPLAY',
  app_installs: 'APP_INSTALLS',
};

/** Graph API error codes (developers.facebook.com/docs/graph-api/guides/error-handling). */
export const metaClassify: ErrorClassifier = (status, body) => {
  const err = pick(body, 'error');
  if (!err) return status >= 400 ? { kind: status >= 500 ? 'transient' : 'invalid' } : null;
  const code = int(pick(err, 'code'));
  const sub = str(pick(err, 'error_subcode'));
  const c = sub ? `${String(code)}/${sub}` : String(code);
  if (code === 190 || code === 102) return { kind: 'auth', code: c };
  if ([4, 17, 32, 613].includes(code) || (code >= 80000 && code <= 80014))
    return { kind: 'rate_limit', code: c };
  if (code === 10 || (code >= 200 && code <= 299)) return { kind: 'permission', code: c };
  if (code === 1 || code === 2) return { kind: 'transient', code: c };
  return { kind: 'invalid', code: c };
};

const status = (s: unknown): EntityStatus => {
  const v = str(s);
  if (v === 'ACTIVE') return 'active';
  if (v === 'PAUSED') return 'paused';
  if (v === 'DELETED' || v === 'ARCHIVED') return 'deleted';
  return 'other';
};

const actionValue = (list: unknown, ...types: string[]): number => {
  let n = 0;
  for (const a of arr(list))
    if (types.includes(str(pick(a, 'action_type')))) n += Number(pick(a, 'value') ?? 0);
  return n;
};

/**
 * Meta Marketing API (Graph API) adapter. Live mode: contract-tested against documented
 * response shapes, NOT verified against a live ad account.
 *
 * OAuth: Facebook Login authorization-code flow with the app secret on the server (no PKCE —
 * the single-use, hashed state protects the callback). The short-lived token is exchanged for a
 * long-lived (~60 day) token; Meta issues no refresh token, so `refresh` re-exchanges the current
 * long-lived token while it is still valid (refreshBeforeSec = 7 days).
 */
export class MetaAdapter implements AdPlatformAdapter {
  readonly platform = 'meta' as const;
  readonly mode = 'live' as const;
  readonly refreshBeforeSec = 7 * 86_400;
  readonly capabilities: AdapterCapabilities = {
    leads: true,
    budgetLevel: 'campaign',
    requiresIdentity: true,
  };
  readonly http: AdHttp;
  private readonly base: string;
  /** Account currency cache (needed for budget unit conversion). */
  private readonly currencies = new Map<string, string>();

  constructor(
    private readonly app: AdAppConfig,
    deps: LiveAdapterDeps = {},
  ) {
    this.http = new AdHttp({
      platform: 'meta',
      hosts: META_HOSTS,
      classify: metaClassify,
      ...(deps.fetch ? { fetch: deps.fetch } : {}),
      ...(deps.sleep ? { sleep: deps.sleep } : {}),
      timeoutMs: deps.timeoutMs ?? 30_000,
    });
    this.base = `https://graph.facebook.com/${app.apiVersion}`;
  }

  authorizeUrl(p: { state: string; codeChallenge: string; redirectUri: string }): string {
    const u = new URL(`https://www.facebook.com/${this.app.apiVersion}/dialog/oauth`);
    u.searchParams.set('client_id', this.app.clientId);
    u.searchParams.set('redirect_uri', p.redirectUri);
    u.searchParams.set('state', p.state);
    u.searchParams.set('response_type', 'code');
    u.searchParams.set('scope', META_SCOPES.join(','));
    return u.toString();
  }

  async exchangeCode(p: { code: string; redirectUri: string }): Promise<TokenSet> {
    const short = await this.http.get<{ access_token: string }>(`${this.base}/oauth/access_token`, {
      query: {
        client_id: this.app.clientId,
        client_secret: this.app.clientSecret,
        redirect_uri: p.redirectUri,
        code: p.code,
      },
    });
    return this.longLived(requireString('meta', short.access_token));
  }

  refresh(longLivedToken: string): Promise<TokenSet> {
    return this.longLived(longLivedToken);
  }

  private async longLived(token: string): Promise<TokenSet> {
    const r = await this.http.get<{ access_token: string; expires_in?: number }>(
      `${this.base}/oauth/access_token`,
      {
        query: {
          grant_type: 'fb_exchange_token',
          client_id: this.app.clientId,
          client_secret: this.app.clientSecret,
          fb_exchange_token: token,
        },
      },
    );
    const accessToken = requireString('meta', r.access_token);
    return {
      accessToken,
      // No refresh token exists; the long-lived token itself is re-exchanged before expiry.
      refreshToken: accessToken,
      ...(r.expires_in ? { expiresInSec: r.expires_in } : {}),
      scopes: [...META_SCOPES],
    };
  }

  private auth(token: string) {
    return { Authorization: `Bearer ${token}` };
  }

  /** Follows `paging.next` links (same host only) up to `maxPages`. */
  private async list(
    token: string,
    path: string,
    query: Record<string, string | number>,
    rateKey: string,
    maxPages = 50,
  ): Promise<unknown[]> {
    const out: unknown[] = [];
    let url: string | null = `${this.base}${path}`;
    let q: Record<string, string | number> | undefined = query;
    for (let i = 0; url && i < maxPages; i++) {
      const page: unknown = await this.http.get(url, {
        headers: this.auth(token),
        rateKey,
        ...(q ? { query: q } : {}),
      });
      out.push(...arr(pick(page, 'data')));
      const next = str(pick(page, 'paging', 'next'));
      url = next ? this.http.checkUrl(next).toString() : null;
      q = undefined; // the next link carries the full query
    }
    return out;
  }

  async accounts(token: string): Promise<AdAccount[]> {
    const rows = await this.list(
      token,
      '/me/adaccounts',
      { fields: 'id,name,currency,account_status', limit: 100 },
      'me',
    );
    return rows
      .filter((r) => int(pick(r, 'account_status')) === 1)
      .map((r) => {
        const a = {
          id: str(pick(r, 'id')),
          name: str(pick(r, 'name')),
          currency: str(pick(r, 'currency')),
        };
        this.currencies.set(a.id, a.currency);
        return a;
      });
  }

  private async currency(token: string, accountId: string): Promise<string> {
    const cached = this.currencies.get(accountId);
    if (cached) return cached;
    const r = await this.http.get(`${this.base}/${accountId}`, {
      headers: this.auth(token),
      query: { fields: 'currency' },
      rateKey: accountId,
    });
    const c = str(pick(r, 'currency')) || 'USD';
    this.currencies.set(accountId, c);
    return c;
  }

  private async insightRows(
    token: string,
    accountId: string,
    range: { from: string; to: string },
    level: 'campaign' | 'adset' | 'ad',
  ) {
    return this.list(
      token,
      `/${accountId}/insights`,
      {
        level,
        time_increment: 1,
        time_range: JSON.stringify({ since: range.from, until: range.to }),
        fields: `campaign_id,campaign_name,${level === 'campaign' ? '' : 'adset_id,adset_name,'}${level === 'ad' ? 'ad_id,ad_name,' : ''}objective,impressions,reach,clicks,inline_link_clicks,spend,actions,action_values,video_thruplay_watched_actions`,
        limit: 500,
      },
      accountId,
    );
  }

  private toInsight(r: unknown): InsightRecord {
    const actions = pick(r, 'actions');
    return {
      campaignId: str(pick(r, 'campaign_id')),
      campaignName: str(pick(r, 'campaign_name')),
      objective: META_TO_OBJECTIVE[str(pick(r, 'objective'))] ?? 'traffic',
      day: str(pick(r, 'date_start')),
      impressions: int(pick(r, 'impressions')),
      reach: int(pick(r, 'reach')),
      clicks: int(pick(r, 'inline_link_clicks') ?? pick(r, 'clicks')),
      landingPageViews: actionValue(actions, 'landing_page_view'),
      engagements: actionValue(actions, 'post_engagement'),
      videoViews: actionValue(actions, 'video_view'),
      thruplays: actionValue(pick(r, 'video_thruplay_watched_actions'), 'video_view'),
      leads: actionValue(actions, 'lead', 'onsite_conversion.lead_grouped'),
      purchases: actionValue(actions, 'purchase', 'offsite_conversion.fb_pixel_purchase'),
      installs: actionValue(actions, 'mobile_app_install', 'app_install'),
      spendMicros: toMicros(pick(r, 'spend')),
      revenueMicros: toMicros(
        actionValue(pick(r, 'action_values'), 'purchase', 'offsite_conversion.fb_pixel_purchase'),
      ),
    };
  }

  async insights(
    token: string,
    accountId: string,
    range: { from: string; to: string },
  ): Promise<InsightRecord[]> {
    return (await this.insightRows(token, accountId, range, 'campaign')).map((r) =>
      this.toInsight(r),
    );
  }

  async adSetInsights(
    token: string,
    accountId: string,
    range: { from: string; to: string },
  ): Promise<AdSetInsightRecord[]> {
    return (await this.insightRows(token, accountId, range, 'adset')).map((r) => ({
      ...this.toInsight(r),
      adSetId: str(pick(r, 'adset_id')),
      adSetName: str(pick(r, 'adset_name')),
    }));
  }

  /** Daily insights per ad (level=ad on the same Insights edge). */
  async adInsights(
    token: string,
    accountId: string,
    range: { from: string; to: string },
  ): Promise<AdLevelInsightRecord[]> {
    return (await this.insightRows(token, accountId, range, 'ad')).map((r) => ({
      ...this.toInsight(r),
      adSetId: str(pick(r, 'adset_id')),
      adSetName: str(pick(r, 'adset_name')),
      adId: str(pick(r, 'ad_id')),
      adName: str(pick(r, 'ad_name')),
    }));
  }

  async structure(token: string, accountId: string): Promise<StructureEntity[]> {
    const cur = await this.currency(token, accountId);
    const budget = (v: unknown) =>
      v === undefined || v === null || v === '' ? null : minorToMicros(v, cur);
    const [campaigns, adsets, ads] = [
      await this.list(
        token,
        `/${accountId}/campaigns`,
        { fields: 'id,name,status,daily_budget,objective', limit: 200 },
        accountId,
      ),
      await this.list(
        token,
        `/${accountId}/adsets`,
        { fields: 'id,name,status,daily_budget,campaign_id', limit: 200 },
        accountId,
      ),
      await this.list(
        token,
        `/${accountId}/ads`,
        { fields: 'id,name,status,adset_id', limit: 200 },
        accountId,
      ),
    ];
    return [
      ...campaigns.map((c) => ({
        level: 'campaign' as const,
        id: str(pick(c, 'id')),
        parentId: null,
        name: str(pick(c, 'name')),
        status: status(pick(c, 'status')),
        dailyBudgetMicros: budget(pick(c, 'daily_budget')),
        objective: META_TO_OBJECTIVE[str(pick(c, 'objective'))] ?? null,
      })),
      ...adsets.map((a) => ({
        level: 'ad_set' as const,
        id: str(pick(a, 'id')),
        parentId: str(pick(a, 'campaign_id')),
        name: str(pick(a, 'name')),
        status: status(pick(a, 'status')),
        dailyBudgetMicros: budget(pick(a, 'daily_budget')),
        objective: null,
      })),
      ...ads.map((a) => ({
        level: 'ad' as const,
        id: str(pick(a, 'id')),
        parentId: str(pick(a, 'adset_id')),
        name: str(pick(a, 'name')),
        status: status(pick(a, 'status')),
        dailyBudgetMicros: null,
        objective: null,
      })),
    ];
  }

  async setStatus(
    token: string,
    accountId: string,
    ref: { level: EntityLevel; id: string },
    to: 'paused' | 'active',
  ) {
    const r = await this.http.post(`${this.base}/${encodeURIComponent(ref.id)}`, {
      headers: this.auth(token),
      form: { status: to === 'paused' ? 'PAUSED' : 'ACTIVE' },
      rateKey: accountId,
      retrySafe: true, // setting a status is idempotent
    });
    return { applied: pick(r, 'success') === true };
  }

  async setDailyBudget(token: string, accountId: string, campaignId: string, amountMicros: number) {
    const cur = await this.currency(token, accountId);
    const r = await this.http.post(`${this.base}/${encodeURIComponent(campaignId)}`, {
      headers: this.auth(token),
      form: { daily_budget: String(microsToMinor(amountMicros, cur)) },
      rateKey: accountId,
      retrySafe: true,
    });
    return { applied: pick(r, 'success') === true };
  }

  async createCampaign(
    token: string,
    accountId: string,
    spec: { name: string; objective: string; dailyBudgetMicros: number },
  ) {
    const cur = await this.currency(token, accountId);
    const r = await this.http.post(`${this.base}/${accountId}/campaigns`, {
      headers: this.auth(token),
      form: {
        name: spec.name,
        objective: OBJECTIVE_TO_META[spec.objective] ?? 'OUTCOME_TRAFFIC',
        status: 'PAUSED',
        special_ad_categories: '[]',
        buying_type: 'AUCTION',
        bid_strategy: 'LOWEST_COST_WITHOUT_CAP',
        daily_budget: String(microsToMinor(spec.dailyBudgetMicros, cur)),
      },
      rateKey: accountId,
    });
    return { externalId: requireString('meta', pick(r, 'id')) };
  }

  async createAdSet(token: string, accountId: string, spec: AdSetSpec) {
    const r = await this.http.post(`${this.base}/${accountId}/adsets`, {
      headers: this.auth(token),
      form: {
        name: spec.name,
        campaign_id: spec.campaignId,
        optimization_goal: GOAL_TO_META[spec.optimizationGoal],
        billing_event: 'IMPRESSIONS',
        status: 'PAUSED',
        targeting: JSON.stringify({
          geo_locations: { countries: spec.countries },
          age_min: spec.ageMin,
          age_max: spec.ageMax,
        }),
        ...(spec.startTime ? { start_time: spec.startTime } : {}),
      },
      rateKey: accountId,
    });
    return { externalId: requireString('meta', pick(r, 'id')) };
  }

  async uploadMedia(token: string, accountId: string, media: MediaUpload) {
    const form = new FormData();
    form.append(
      'filename',
      new Blob([new Uint8Array(media.bytes)], { type: media.mimeType }),
      media.fileName,
    );
    const r = await this.http.post<unknown>(`${this.base}/${accountId}/adimages`, {
      headers: this.auth(token),
      body: form,
      rateKey: accountId,
    });
    const images = pick(r, 'images');
    const first: unknown =
      images && typeof images === 'object' ? Object.values(images)[0] : undefined;
    return { mediaRef: requireString('meta', pick(first, 'hash')) };
  }

  async createAd(token: string, accountId: string, spec: AdSpec) {
    if (!spec.identityId)
      throw Object.assign(new AdApiError('meta', 'invalid'), {
        message: 'meta: a Facebook Page must be selected for this connection.',
      });
    const creative = await this.http.post(`${this.base}/${accountId}/adcreatives`, {
      headers: this.auth(token),
      form: {
        name: `${spec.name} — creative`,
        object_story_spec: JSON.stringify({
          page_id: spec.identityId,
          link_data: {
            image_hash: spec.mediaRef,
            link: spec.linkUrl,
            message: spec.primaryText,
            name: spec.headline,
            call_to_action: { type: spec.callToAction, value: { link: spec.linkUrl } },
          },
        }),
      },
      rateKey: accountId,
    });
    const creativeId = requireString('meta', pick(creative, 'id'));
    const ad = await this.http.post(`${this.base}/${accountId}/ads`, {
      headers: this.auth(token),
      form: {
        name: spec.name,
        adset_id: spec.adSetId,
        creative: JSON.stringify({ creative_id: creativeId }),
        status: 'PAUSED',
      },
      rateKey: accountId,
    });
    return { externalId: requireString('meta', pick(ad, 'id')) };
  }

  /** Lead-form submissions of the account's lead-generation ads (needs `leads_retrieval`). */
  async leads(token: string, accountId: string, since: Date): Promise<LeadRecord[]> {
    const entities = await this.structure(token, accountId);
    const leadCampaigns = new Set(
      entities
        .filter((e) => e.level === 'campaign' && e.objective === 'lead_generation')
        .map((e) => e.id),
    );
    const adSetCampaign = new Map(
      entities.filter((e) => e.level === 'ad_set').map((e) => [e.id, e.parentId ?? '']),
    );
    const ads = entities.filter(
      (e) => e.level === 'ad' && leadCampaigns.has(adSetCampaign.get(e.parentId ?? '') ?? ''),
    );
    const out: LeadRecord[] = [];
    for (const ad of ads.slice(0, 200)) {
      const rows = await this.list(
        token,
        `/${ad.id}/leads`,
        {
          fields: 'id,created_time,ad_id,campaign_id,form_id,field_data',
          filtering: JSON.stringify([
            {
              field: 'time_created',
              operator: 'GREATER_THAN',
              value: Math.floor(since.getTime() / 1000),
            },
          ]),
          limit: 500,
        },
        accountId,
        20,
      );
      for (const l of rows) {
        const fields: Record<string, string> = {};
        for (const f of arr(pick(l, 'field_data')))
          fields[str(pick(f, 'name'))] = arr(pick(f, 'values')).map(str).join(', ');
        out.push({
          externalId: str(pick(l, 'id')),
          createdAt: str(pick(l, 'created_time')),
          campaignId: str(pick(l, 'campaign_id')) || null,
          adId: str(pick(l, 'ad_id')) || ad.id,
          formId: str(pick(l, 'form_id')) || null,
          fields,
        });
      }
    }
    return out;
  }
}
