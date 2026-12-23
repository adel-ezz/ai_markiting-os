import { AdApiError, AdHttp, int, type ErrorClassifier } from '../../http/ad-http.js';
import type {
  AdSetInsightRecord,
  AdLevelInsightRecord,
  AdSpec,
  AdAccount,
  AdapterCapabilities,
  AdPlatformAdapter,
  AdSetSpec,
  EntityLevel,
  EntityStatus,
  InsightRecord,
  LeadRecord,
  MediaUpload,
  StructureEntity,
  TokenSet,
} from '../ad-platform.adapter.js';
import {
  arr,
  notSupported,
  specInvalid,
  pick,
  requireString,
  str,
  type AdAppConfig,
  type LiveAdapterDeps,
} from './common.js';

export const GOOGLE_HOSTS = ['googleads.googleapis.com', 'oauth2.googleapis.com'] as const;
const SCOPE = 'https://www.googleapis.com/auth/adwords';

const CHANNEL_TO_OBJECTIVE: Record<string, string> = {
  SEARCH: 'traffic',
  DISPLAY: 'awareness',
  VIDEO: 'video_views',
  SHOPPING: 'sales',
  PERFORMANCE_MAX: 'sales',
  MULTI_CHANNEL: 'app_installs',
  DEMAND_GEN: 'engagement',
};
/** Campaign shells the API creates: Display for awareness/reach, Search otherwise. */
const OBJECTIVE_TO_CHANNEL = (o: string) =>
  o === 'awareness' || o === 'reach' ? 'DISPLAY' : 'SEARCH';

export const googleClassify: ErrorClassifier = (status, body) => {
  if (status < 400) return null;
  const code = str(pick(body, 'error', 'status')) || undefined;
  const c = code ? { code } : {};
  if (status === 401) return { kind: 'auth', ...c };
  if (status === 403) return { kind: 'permission', ...c };
  if (status === 429) return { kind: 'rate_limit', ...c };
  if (status >= 500) return { kind: 'transient', ...c };
  return { kind: 'invalid', ...c };
};

const status = (s: unknown): EntityStatus => {
  const v = str(s);
  if (v === 'ENABLED') return 'active';
  if (v === 'PAUSED') return 'paused';
  if (v === 'REMOVED') return 'deleted';
  return 'other';
};

/** A YYYY-MM-DD date safe to embed in GAQL. */
const isoDay = (d: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) throw new AdApiError('google', 'invalid');
  return d;
};

const digits = (id: string) => {
  const d = id.replace(/-/g, '');
  if (!/^\d{1,20}$/.test(d)) throw new AdApiError('google', 'invalid');
  return d;
};

/**
 * Google Ads API (REST) adapter. Live mode: contract-tested against documented response shapes,
 * NOT verified against a live account. Needs an approved developer token (Basic access or above
 * for production accounts). OAuth 2.0 authorization code WITH PKCE (S256) and offline access.
 *
 * Supported: accounts, daily insights, structure, status (campaign/ad group/ad), campaign budget,
 * paused Search/Display campaign shells, ad groups, image assets and lead-form submissions.
 * Responsive ads need several headlines/descriptions/images and are created in Google Ads.
 */
export class GoogleAdsAdapter implements AdPlatformAdapter {
  readonly platform = 'google' as const;
  readonly mode = 'live' as const;
  readonly capabilities: AdapterCapabilities = {
    leads: true,
    budgetLevel: 'campaign',
    requiresIdentity: false,
  };
  readonly http: AdHttp;
  private readonly base: string;

  constructor(
    private readonly app: AdAppConfig,
    deps: LiveAdapterDeps = {},
  ) {
    this.http = new AdHttp({
      platform: 'google',
      hosts: GOOGLE_HOSTS,
      classify: googleClassify,
      ...(deps.fetch ? { fetch: deps.fetch } : {}),
      ...(deps.sleep ? { sleep: deps.sleep } : {}),
      timeoutMs: deps.timeoutMs ?? 30_000,
    });
    this.base = `https://googleads.googleapis.com/${app.apiVersion}`;
  }

  authorizeUrl(p: { state: string; codeChallenge: string; redirectUri: string }): string {
    const u = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    u.searchParams.set('client_id', this.app.clientId);
    u.searchParams.set('redirect_uri', p.redirectUri);
    u.searchParams.set('response_type', 'code');
    u.searchParams.set('scope', SCOPE);
    u.searchParams.set('access_type', 'offline');
    u.searchParams.set('prompt', 'consent');
    u.searchParams.set('state', p.state);
    u.searchParams.set('code_challenge', p.codeChallenge);
    u.searchParams.set('code_challenge_method', 'S256');
    return u.toString();
  }

  private async token(form: Record<string, string>): Promise<TokenSet> {
    const r = await this.http.post('https://oauth2.googleapis.com/token', {
      form: { client_id: this.app.clientId, client_secret: this.app.clientSecret, ...form },
    });
    const refresh = str(pick(r, 'refresh_token'));
    const exp = int(pick(r, 'expires_in'));
    return {
      accessToken: requireString('google', pick(r, 'access_token')),
      ...(refresh ? { refreshToken: refresh } : {}),
      ...(exp ? { expiresInSec: exp } : {}),
      scopes: str(pick(r, 'scope') ?? SCOPE)
        .split(' ')
        .filter(Boolean),
    };
  }

  exchangeCode(p: { code: string; codeVerifier: string; redirectUri: string }): Promise<TokenSet> {
    return this.token({
      grant_type: 'authorization_code',
      code: p.code,
      code_verifier: p.codeVerifier,
      redirect_uri: p.redirectUri,
    });
  }

  refresh(refreshToken: string): Promise<TokenSet> {
    return this.token({ grant_type: 'refresh_token', refresh_token: refreshToken });
  }

  private h(token: string): Record<string, string> {
    if (!this.app.developerToken)
      throw new AdApiError('google', 'permission', undefined, 'DEVELOPER_TOKEN_MISSING');
    return {
      Authorization: `Bearer ${token}`,
      'developer-token': this.app.developerToken,
      ...(this.app.loginCustomerId
        ? { 'login-customer-id': digits(this.app.loginCustomerId) }
        : {}),
    };
  }

  /** GAQL search with nextPageToken paging. */
  async search(
    token: string,
    customerId: string,
    query: string,
    maxPages = 50,
  ): Promise<unknown[]> {
    const out: unknown[] = [];
    let pageToken: string | undefined;
    for (let i = 0; i < maxPages; i++) {
      const r = await this.http.post(
        `${this.base}/customers/${digits(customerId)}/googleAds:search`,
        {
          headers: this.h(token),
          json: { query, ...(pageToken ? { pageToken } : {}) },
          rateKey: customerId,
          retrySafe: true, // search is read-only
        },
      );
      out.push(...arr(pick(r, 'results')));
      pageToken = str(pick(r, 'nextPageToken')) || undefined;
      if (!pageToken) break;
    }
    return out;
  }

  private async mutate(token: string, customerId: string, resource: string, operations: unknown[]) {
    const r = await this.http.post(
      `${this.base}/customers/${digits(customerId)}/${resource}:mutate`,
      {
        headers: this.h(token),
        json: { operations },
        rateKey: customerId,
      },
    );
    return arr(pick(r, 'results')).map((x) => str(pick(x, 'resourceName')));
  }

  async accounts(token: string): Promise<AdAccount[]> {
    const r = await this.http.get(`${this.base}/customers:listAccessibleCustomers`, {
      headers: this.h(token),
    });
    const out: AdAccount[] = [];
    for (const rn of arr(pick(r, 'resourceNames')).slice(0, 50)) {
      const id = str(rn).replace('customers/', '');
      const rows = await this.search(
        token,
        id,
        'SELECT customer.id, customer.descriptive_name, customer.currency_code, customer.manager FROM customer',
      );
      const c = pick(rows[0], 'customer');
      if (!c || pick(c, 'manager') === true) continue; // managers have no campaigns
      out.push({
        id,
        name: str(pick(c, 'descriptiveName')) || id,
        currency: str(pick(c, 'currencyCode')),
      });
    }
    return out;
  }

  async insights(
    token: string,
    accountId: string,
    range: { from: string; to: string },
  ): Promise<InsightRecord[]> {
    const rows = await this.search(token, accountId, metricsQuery('campaign', range));
    return rows.map(googleRow);
  }

  /** Ad group (audience) rows from the same metrics at ad_group level. */
  async adSetInsights(
    token: string,
    accountId: string,
    range: { from: string; to: string },
  ): Promise<AdSetInsightRecord[]> {
    const rows = await this.search(token, accountId, metricsQuery('ad_group', range));
    return rows.map((r) => ({
      ...googleRow(r),
      adSetId: str(pick(r, 'adGroup', 'id')),
      adSetName: str(pick(r, 'adGroup', 'name')),
    }));
  }

  /** Ad rows (ad_group_ad); ids use the "<adGroupId>~<adId>" form of `structure`. */
  async adInsights(
    token: string,
    accountId: string,
    range: { from: string; to: string },
  ): Promise<AdLevelInsightRecord[]> {
    const rows = await this.search(token, accountId, metricsQuery('ad_group_ad', range));
    return rows.map((r) => {
      const group = str(pick(r, 'adGroup', 'id'));
      const adId = str(pick(r, 'adGroupAd', 'ad', 'id'));
      return {
        ...googleRow(r),
        adSetId: group,
        adSetName: str(pick(r, 'adGroup', 'name')),
        adId: `${group}~${adId}`,
        adName: str(pick(r, 'adGroupAd', 'ad', 'name')) || adId,
      };
    });
  }

  async structure(token: string, accountId: string): Promise<StructureEntity[]> {
    const campaigns = await this.search(
      token,
      accountId,
      "SELECT campaign.id, campaign.name, campaign.status, campaign.advertising_channel_type, campaign_budget.amount_micros FROM campaign WHERE campaign.status != 'REMOVED'",
    );
    const groups = await this.search(
      token,
      accountId,
      "SELECT ad_group.id, ad_group.name, ad_group.status, campaign.id FROM ad_group WHERE ad_group.status != 'REMOVED'",
    );
    const ads = await this.search(
      token,
      accountId,
      "SELECT ad_group_ad.ad.id, ad_group_ad.ad.name, ad_group_ad.status, ad_group.id FROM ad_group_ad WHERE ad_group_ad.status != 'REMOVED'",
    );
    return [
      ...campaigns.map((r) => ({
        level: 'campaign' as const,
        id: str(pick(r, 'campaign', 'id')),
        parentId: null,
        name: str(pick(r, 'campaign', 'name')),
        status: status(pick(r, 'campaign', 'status')),
        dailyBudgetMicros:
          pick(r, 'campaignBudget', 'amountMicros') === undefined
            ? null
            : int(pick(r, 'campaignBudget', 'amountMicros')),
        objective: CHANNEL_TO_OBJECTIVE[str(pick(r, 'campaign', 'advertisingChannelType'))] ?? null,
      })),
      ...groups.map((r) => ({
        level: 'ad_set' as const,
        id: str(pick(r, 'adGroup', 'id')),
        parentId: str(pick(r, 'campaign', 'id')),
        name: str(pick(r, 'adGroup', 'name')),
        status: status(pick(r, 'adGroup', 'status')),
        dailyBudgetMicros: null,
        objective: null,
      })),
      ...ads.map((r) => {
        const group = str(pick(r, 'adGroup', 'id'));
        const adId = str(pick(r, 'adGroupAd', 'ad', 'id'));
        return {
          level: 'ad' as const,
          // Ad group ads are addressed as "<adGroupId>~<adId>".
          id: `${group}~${adId}`,
          parentId: group,
          name: str(pick(r, 'adGroupAd', 'ad', 'name')) || adId,
          status: status(pick(r, 'adGroupAd', 'status')),
          dailyBudgetMicros: null,
          objective: null,
        };
      }),
    ];
  }

  async setStatus(
    token: string,
    accountId: string,
    ref: { level: EntityLevel; id: string },
    to: 'paused' | 'active',
  ) {
    const cid = digits(accountId);
    const routes: Record<EntityLevel, () => [string, string]> = {
      campaign: () => ['campaigns', `customers/${cid}/campaigns/${digits(ref.id)}`],
      ad_set: () => ['adGroups', `customers/${cid}/adGroups/${digits(ref.id)}`],
      ad: () => [
        'adGroupAds',
        `customers/${cid}/adGroupAds/${ref.id.split('~').map(digits).join('~')}`,
      ],
    };
    const [resource, name] = routes[ref.level]();
    await this.mutate(token, accountId, resource, [
      {
        update: { resourceName: name, status: to === 'paused' ? 'PAUSED' : 'ENABLED' },
        updateMask: 'status',
      },
    ]);
    return { applied: true };
  }

  async setDailyBudget(token: string, accountId: string, campaignId: string, amountMicros: number) {
    const rows = await this.search(
      token,
      accountId,
      `SELECT campaign.campaign_budget FROM campaign WHERE campaign.id = ${digits(campaignId)}`,
    );
    const budget = requireString('google', pick(rows[0], 'campaign', 'campaignBudget'));
    await this.mutate(token, accountId, 'campaignBudgets', [
      {
        update: { resourceName: budget, amountMicros: String(amountMicros) },
        updateMask: 'amount_micros',
      },
    ]);
    return { applied: true };
  }

  async createCampaign(
    token: string,
    accountId: string,
    spec: { name: string; objective: string; dailyBudgetMicros: number },
  ) {
    const [budget] = await this.mutate(token, accountId, 'campaignBudgets', [
      {
        create: {
          name: `${spec.name} budget ${Date.now().toString(36)}`,
          amountMicros: String(spec.dailyBudgetMicros),
          deliveryMethod: 'STANDARD',
          explicitlyShared: false,
        },
      },
    ]);
    const channel = OBJECTIVE_TO_CHANNEL(spec.objective);
    const [campaign] = await this.mutate(token, accountId, 'campaigns', [
      {
        create: {
          name: spec.name,
          status: 'PAUSED',
          advertisingChannelType: channel,
          campaignBudget: requireString('google', budget),
          maximizeClicks: {},
          containsEuPoliticalAdvertising: 'DOES_NOT_CONTAIN_EU_POLITICAL_ADVERTISING',
          ...(channel === 'SEARCH'
            ? {
                networkSettings: {
                  targetGoogleSearch: true,
                  targetSearchNetwork: true,
                  targetContentNetwork: false,
                },
              }
            : {}),
        },
      },
    ]);
    return { externalId: requireString('google', campaign).split('/').pop() ?? '' };
  }

  async createAdSet(token: string, accountId: string, spec: AdSetSpec) {
    const rows = await this.search(
      token,
      accountId,
      `SELECT campaign.advertising_channel_type FROM campaign WHERE campaign.id = ${digits(spec.campaignId)}`,
    );
    const channel = str(pick(rows[0], 'campaign', 'advertisingChannelType'));
    const [group] = await this.mutate(token, accountId, 'adGroups', [
      {
        create: {
          name: spec.name,
          campaign: `customers/${digits(accountId)}/campaigns/${digits(spec.campaignId)}`,
          status: 'PAUSED',
          type: channel === 'DISPLAY' ? 'DISPLAY_STANDARD' : 'SEARCH_STANDARD',
        },
      },
    ]);
    return { externalId: requireString('google', group).split('/').pop() ?? '' };
  }

  async uploadMedia(token: string, accountId: string, media: MediaUpload) {
    const [asset] = await this.mutate(token, accountId, 'assets', [
      {
        create: {
          name: media.fileName,
          type: 'IMAGE',
          imageAsset: { data: media.bytes.toString('base64') },
        },
      },
    ]);
    return { mediaRef: requireString('google', asset) };
  }

  /**
   * Responsive search ad (SEARCH_STANDARD ad group) or responsive display ad (DISPLAY_STANDARD),
   * created PAUSED. Limits from the v26 reference (ResponsiveSearchAdInfo, ResponsiveDisplayAdInfo
   * and the RSA guide): search 3-15 headlines of at most 30 characters and 2-4 descriptions of at
   * most 90; display 1-5 headlines, 1-5 descriptions, a long headline of at most 90, a business
   * name of at most 25, one 1.91:1 and one 1:1 image. Violations are refused before any call.
   */
  async createAd(token: string, accountId: string, spec: AdSpec) {
    const rows = await this.search(
      token,
      accountId,
      `SELECT ad_group.type FROM ad_group WHERE ad_group.id = ${digits(spec.adSetId)}`,
    );
    const type = str(pick(rows[0], 'adGroup', 'type'));
    const headlines = [spec.headline, ...(spec.extraHeadlines ?? [])].map((h) => h.trim());
    const descriptions = (spec.descriptions ?? [spec.primaryText]).map((d) => d.trim());
    const text = (xs: string[]) => xs.map((t) => ({ text: t }));
    let ad: Record<string, unknown>;
    if (type === 'SEARCH_STANDARD') {
      googleLimit(
        headlines.length >= 3 && headlines.length <= 15,
        'a search ad needs 3-15 headlines',
      );
      googleLimit(
        headlines.every((h) => h.length <= 30),
        'headlines are at most 30 characters',
      );
      googleLimit(
        descriptions.length >= 2 && descriptions.length <= 4,
        'a search ad needs 2-4 descriptions',
      );
      googleLimit(
        descriptions.every((d) => d.length <= 90),
        'descriptions are at most 90 characters',
      );
      ad = { responsiveSearchAd: { headlines: text(headlines), descriptions: text(descriptions) } };
    } else if (type === 'DISPLAY_STANDARD') {
      googleLimit(headlines.length <= 5, 'a display ad takes 1-5 headlines');
      googleLimit(
        headlines.every((h) => h.length <= 30),
        'headlines are at most 30 characters',
      );
      googleLimit(descriptions.length <= 5, 'a display ad takes 1-5 descriptions');
      googleLimit(
        descriptions.every((d) => d.length <= 90),
        'descriptions are at most 90 characters',
      );
      googleLimit(
        !!spec.longHeadline,
        'a display ad needs a long headline (at most 90 characters)',
      );
      googleLimit(
        !!spec.businessName,
        'a display ad needs a business name (at most 25 characters)',
      );
      googleLimit(!!spec.squareMediaRef, 'a display ad needs a square (1:1) image as well');
      ad = {
        responsiveDisplayAd: {
          marketingImages: [{ asset: spec.mediaRef }],
          squareMarketingImages: [{ asset: spec.squareMediaRef }],
          headlines: text(headlines),
          longHeadline: { text: spec.longHeadline },
          descriptions: text(descriptions),
          businessName: spec.businessName,
        },
      };
    } else throw notSupported('google', `ads in "${type || 'unknown'}" ad groups`);
    const [created] = await this.mutate(token, accountId, 'adGroupAds', [
      {
        create: {
          adGroup: `customers/${digits(accountId)}/adGroups/${digits(spec.adSetId)}`,
          status: 'PAUSED',
          ad: { name: spec.name.slice(0, 255), finalUrls: [spec.linkUrl], ...ad },
        },
      },
    ]);
    // customers/{c}/adGroupAds/{adGroupId}~{adId}
    return { externalId: requireString('google', created).split('~').pop() ?? '' };
  }

  async leads(token: string, accountId: string, since: Date): Promise<LeadRecord[]> {
    const ts = since.toISOString().replace('T', ' ').slice(0, 19);
    const rows = await this.search(
      token,
      accountId,
      `SELECT lead_form_submission_data.id, lead_form_submission_data.campaign, lead_form_submission_data.ad_group_ad, ` +
        `lead_form_submission_data.asset, lead_form_submission_data.submission_date_time, ` +
        `lead_form_submission_data.lead_form_submission_fields FROM lead_form_submission_data ` +
        `WHERE lead_form_submission_data.submission_date_time >= '${ts}'`,
      20,
    );
    return rows.map((r) => {
      const d = pick(r, 'leadFormSubmissionData');
      const fields: Record<string, string> = {};
      for (const f of arr(pick(d, 'leadFormSubmissionFields')))
        fields[str(pick(f, 'fieldType')).toLowerCase()] = str(pick(f, 'fieldValue'));
      const adGroupAd = str(pick(d, 'adGroupAd')).split('/').pop() ?? '';
      return {
        externalId: str(pick(d, 'id')),
        createdAt: str(pick(d, 'submissionDateTime')),
        campaignId: str(pick(d, 'campaign')).split('/').pop() || null,
        adId: adGroupAd || null,
        formId: str(pick(d, 'asset')).split('/').pop() || null,
        fields,
      };
    });
  }
}

function googleLimit(ok: boolean, message: string): void {
  if (!ok) throw specInvalid('google', 'AD_LIMITS', message);
}

function metricsQuery(
  from: 'campaign' | 'ad_group' | 'ad_group_ad',
  range: { from: string; to: string },
) {
  return (
    `SELECT campaign.id, campaign.name, campaign.advertising_channel_type, ` +
    (from === 'campaign' ? '' : 'ad_group.id, ad_group.name, ') +
    (from === 'ad_group_ad' ? 'ad_group_ad.ad.id, ad_group_ad.ad.name, ' : '') +
    `segments.date, metrics.impressions, metrics.clicks, metrics.cost_micros, metrics.conversions, ` +
    `metrics.conversions_value, metrics.video_views, metrics.engagements ` +
    `FROM ${from} WHERE segments.date BETWEEN '${isoDay(range.from)}' AND '${isoDay(range.to)}'`
  );
}

function googleRow(r: unknown): InsightRecord {
  const objective =
    CHANNEL_TO_OBJECTIVE[str(pick(r, 'campaign', 'advertisingChannelType'))] ?? 'traffic';
  const conversions = Math.round(Number(pick(r, 'metrics', 'conversions') ?? 0));
  return {
    campaignId: str(pick(r, 'campaign', 'id')),
    campaignName: str(pick(r, 'campaign', 'name')),
    objective,
    day: str(pick(r, 'segments', 'date')),
    impressions: int(pick(r, 'metrics', 'impressions')),
    reach: 0, // not available per day
    clicks: int(pick(r, 'metrics', 'clicks')),
    landingPageViews: 0,
    engagements: int(pick(r, 'metrics', 'engagements')),
    videoViews: int(pick(r, 'metrics', 'videoViews')),
    thruplays: 0,
    leads: objective === 'sales' || objective === 'app_installs' ? 0 : conversions,
    purchases: objective === 'sales' ? conversions : 0,
    installs: objective === 'app_installs' ? conversions : 0,
    spendMicros: int(pick(r, 'metrics', 'costMicros')),
    revenueMicros: Math.round(Number(pick(r, 'metrics', 'conversionsValue') ?? 0) * 1_000_000),
  };
}
