import { createHash } from 'node:crypto';
import { parseCsv } from '@amos/shared';
import { AdHttp, int, toMicros, type ErrorClassifier } from '../../http/ad-http.js';
import type {
  AdAccount,
  AdapterCapabilities,
  AdPlatformAdapter,
  AdSetInsightRecord,
  AdLevelInsightRecord,
  AdSetSpec,
  AdSpec,
  CallToAction,
  EntityLevel,
  EntityStatus,
  InsightRecord,
  LeadRecord,
  MediaUpload,
  OptimizationGoal,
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

export const TIKTOK_HOSTS = ['business-api.tiktok.com'] as const;

const OBJECTIVE_TO_TIKTOK: Record<string, string> = {
  awareness: 'REACH',
  reach: 'REACH',
  traffic: 'TRAFFIC',
  engagement: 'ENGAGEMENT',
  video_views: 'VIDEO_VIEWS',
  lead_generation: 'LEAD_GENERATION',
  sales: 'WEB_CONVERSIONS',
  retargeting: 'WEB_CONVERSIONS',
  app_installs: 'APP_PROMOTION',
};
const TIKTOK_TO_OBJECTIVE: Record<string, string> = {
  REACH: 'reach',
  TRAFFIC: 'traffic',
  ENGAGEMENT: 'engagement',
  VIDEO_VIEWS: 'video_views',
  LEAD_GENERATION: 'lead_generation',
  WEB_CONVERSIONS: 'sales',
  PRODUCT_SALES: 'sales',
  APP_PROMOTION: 'app_installs',
};

/**
 * TikTok returns HTTP 200 with a non-zero `code` on failure. Codes from the TikTok API for
 * Business error-code reference; anything unknown is treated as a rejected request.
 */
export const tiktokClassify: ErrorClassifier = (status, body) => {
  if (status >= 500) return { kind: 'transient' };
  if (status === 429) return { kind: 'rate_limit' };
  if (status >= 400) return { kind: status === 401 ? 'auth' : 'invalid' };
  const code = int(pick(body, 'code'));
  if (code === 0) return null;
  const c = String(code);
  if ([40100, 40133, 50002].includes(code)) return { kind: 'rate_limit', code: c };
  if ([40102, 40104, 40105].includes(code)) return { kind: 'auth', code: c };
  if ([40001, 40003, 40007].includes(code)) return { kind: 'permission', code: c };
  if (code >= 50000) return { kind: 'transient', code: c };
  return { kind: 'invalid', code: c };
};

/**
 * Ad group settings per optimisation goal for single-image ads (TikTok API v1.3, "Create single
 * image ads" and "/adgroup/create/"): single-image ads run only on Pangle placement, under a
 * Traffic or Lead generation (optimisation location Website) campaign. Website-form lead groups
 * optimise for clicks without a pixel. Other goals need a pixel, an app or video creatives.
 */
const TIKTOK_GOALS: Partial<
  Record<
    OptimizationGoal,
    { objective: string; promotion: string; target?: string; goal: string; billing: string }
  >
> = {
  link_clicks: { objective: 'TRAFFIC', promotion: 'WEBSITE', goal: 'CLICK', billing: 'CPC' },
  leads: {
    objective: 'LEAD_GENERATION',
    promotion: 'LEAD_GENERATION',
    target: 'EXTERNAL_WEBSITE',
    goal: 'CLICK',
    billing: 'CPC',
  },
};

/** TikTok age buckets (Enumeration - Age Group); 13-17 is never targeted by this system. */
const AGE_BUCKETS: [string, number, number][] = [
  ['AGE_18_24', 18, 24],
  ['AGE_25_34', 25, 34],
  ['AGE_35_44', 35, 44],
  ['AGE_45_54', 45, 54],
  ['AGE_55_100', 55, 100],
];
export function tiktokAgeGroups(min: number, max: number): string[] {
  return AGE_BUCKETS.filter(([, lo, hi]) => hi >= Math.max(min, 18) && lo <= max).map(([k]) => k);
}

const TIKTOK_CTA: Record<CallToAction, string> = {
  LEARN_MORE: 'LEARN_MORE',
  SIGN_UP: 'SIGN_UP',
  SHOP_NOW: 'SHOP_NOW',
  CONTACT_US: 'CONTACT_US',
  DOWNLOAD: 'DOWNLOAD_NOW',
};

/** "YYYY-MM-DD HH:MM:SS" in UTC, the format TikTok expects for schedules. */
export const tiktokTime = (d: Date) => d.toISOString().slice(0, 19).replace('T', ' ');

/** Lead CSV columns that describe the ad, not the person (download task output). */
const LEAD_META_COLUMNS = new Set([
  'lead_id',
  'created_time',
  'ad_id',
  'ad_name',
  'adgroup_id',
  'adgroup_name',
  'campaign_id',
  'campaign_name',
  'form_id',
  'form_name',
]);
const LEAD_FIELD_ALIASES: Record<string, string> = {
  name: 'full_name',
  email: 'email',
  phone_number: 'phone_number',
};
const column = (h: string) =>
  h
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '');

/** Parses a TikTok lead download CSV ("2020-06-24 12:18:11(UTC+00:00)" timestamps). */
export function parseTikTokLeadCsv(csv: string): LeadRecord[] {
  const [header, ...rows] = parseCsv(csv.replace(/^\uFEFF/, ''));
  if (!header) return [];
  const cols = header.map(column);
  const out: LeadRecord[] = [];
  for (const row of rows) {
    const get = (k: string) => (row[cols.indexOf(k)] ?? '').trim();
    const id = get('lead_id');
    if (!id) continue;
    const m = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})/.exec(get('created_time'));
    const fields: Record<string, string> = {};
    cols.forEach((c, i) => {
      const v = (row[i] ?? '').trim();
      if (!LEAD_META_COLUMNS.has(c) && c && v) fields[LEAD_FIELD_ALIASES[c] ?? c] = v;
    });
    const nz = (v: string) => (v && v !== '0' ? v : null);
    out.push({
      externalId: id,
      createdAt: m ? `${m[1] ?? ''}T${m[2] ?? ''}Z` : new Date(0).toISOString(),
      campaignId: nz(get('campaign_id')),
      adId: nz(get('ad_id')),
      formId: nz(get('form_id')),
      fields,
    });
  }
  return out;
}

const status = (s: unknown): EntityStatus => {
  const v = str(s);
  if (v === 'ENABLE') return 'active';
  if (v === 'DISABLE') return 'paused';
  if (v === 'DELETE') return 'deleted';
  return 'other';
};

/**
 * TikTok API for Business adapter. Live mode: contract-tested against documented response
 * shapes, NOT verified against a live advertiser account.
 *
 * OAuth: the TikTok "portal/auth" authorization with the app secret on the server; TikTok issues
 * long-lived advertiser access tokens without a refresh token (re-authorise to rotate).
 * Ad groups and single-image ads are created paused on Pangle placement (TikTok supports image
 * ads only there; TikTok-feed ads need video, which this system does not upload yet). Countries
 * are resolved to TikTok location ids with /tool/region/. Leads come from Instant Form download
 * tasks (/page/lead/task/). Field names verified against the v1.3 docs on 2026-12-16.
 */
export class TikTokAdapter implements AdPlatformAdapter {
  readonly platform = 'tiktok' as const;
  readonly mode = 'live' as const;
  readonly capabilities: AdapterCapabilities = {
    leads: true,
    budgetLevel: 'campaign',
    requiresIdentity: true,
  };
  readonly http: AdHttp;
  private readonly base: string;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(
    private readonly app: AdAppConfig,
    deps: LiveAdapterDeps = {},
  ) {
    this.http = new AdHttp({
      platform: 'tiktok',
      hosts: TIKTOK_HOSTS,
      classify: tiktokClassify,
      ...(deps.fetch ? { fetch: deps.fetch } : {}),
      ...(deps.sleep ? { sleep: deps.sleep } : {}),
      timeoutMs: deps.timeoutMs ?? 30_000,
    });
    this.base = `https://business-api.tiktok.com/open_api/${app.apiVersion}`;
    this.sleep = deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  authorizeUrl(p: { state: string; codeChallenge: string; redirectUri: string }): string {
    const u = new URL('https://business-api.tiktok.com/portal/auth');
    u.searchParams.set('app_id', this.app.clientId);
    u.searchParams.set('state', p.state);
    u.searchParams.set('redirect_uri', p.redirectUri);
    return u.toString();
  }

  async exchangeCode(p: { code: string }): Promise<TokenSet> {
    const r = await this.http.post(`${this.base}/oauth2/access_token/`, {
      json: { app_id: this.app.clientId, secret: this.app.clientSecret, auth_code: p.code },
    });
    return {
      accessToken: requireString('tiktok', pick(r, 'data', 'access_token')),
      scopes: arr(pick(r, 'data', 'scope')).map(str),
    };
  }

  refresh(): Promise<TokenSet> {
    return Promise.reject(notSupported('tiktok', 'token refresh (reconnect the account)'));
  }

  private h(token: string) {
    return { 'Access-Token': token };
  }

  /** Paged GET over `data.list` with `data.page_info.total_page`. */
  private async pages(
    token: string,
    path: string,
    query: Record<string, string | number>,
    rateKey: string,
    maxPages = 50,
    pageSize = 1000,
  ): Promise<unknown[]> {
    const out: unknown[] = [];
    for (let page = 1; page <= maxPages; page++) {
      const r = await this.http.get(`${this.base}${path}`, {
        headers: this.h(token),
        query: { ...query, page, page_size: pageSize },
        rateKey,
      });
      out.push(...arr(pick(r, 'data', 'list')));
      const total = int(pick(r, 'data', 'page_info', 'total_page'));
      if (page >= total) break;
    }
    return out;
  }

  async accounts(token: string): Promise<AdAccount[]> {
    const r = await this.http.get(`${this.base}/oauth2/advertiser/get/`, {
      headers: this.h(token),
      query: { app_id: this.app.clientId, secret: this.app.clientSecret },
    });
    const ids = arr(pick(r, 'data', 'list')).map((a) => str(pick(a, 'advertiser_id')));
    if (!ids.length) return [];
    const info = await this.http.get(`${this.base}/advertiser/info/`, {
      headers: this.h(token),
      query: {
        advertiser_ids: JSON.stringify(ids.slice(0, 100)),
        fields: JSON.stringify(['advertiser_id', 'name', 'currency']),
      },
    });
    return arr(pick(info, 'data', 'list')).map((a) => ({
      id: str(pick(a, 'advertiser_id')),
      name: str(pick(a, 'name')),
      currency: str(pick(a, 'currency')),
    }));
  }

  /** Daily report rows at campaign or ad group level (/report/integrated/get/, BASIC). */
  private async report(
    token: string,
    accountId: string,
    range: { from: string; to: string },
    level: 'campaign' | 'adgroup' | 'ad',
  ) {
    const adGroup = level !== 'campaign';
    const ad = level === 'ad';
    const rows = await this.pages(
      token,
      '/report/integrated/get/',
      {
        advertiser_id: accountId,
        report_type: 'BASIC',
        data_level: ad ? 'AUCTION_AD' : adGroup ? 'AUCTION_ADGROUP' : 'AUCTION_CAMPAIGN',
        dimensions: JSON.stringify([
          ad ? 'ad_id' : adGroup ? 'adgroup_id' : 'campaign_id',
          'stat_time_day',
        ]),
        metrics: JSON.stringify([
          ...(ad ? ['ad_name', 'adgroup_id'] : []),
          ...(adGroup ? ['adgroup_name', 'campaign_id'] : []),
          'campaign_name',
          'objective_type',
          'spend',
          'impressions',
          'reach',
          'clicks',
          'conversion',
          'video_play_actions',
          'video_views_p100',
        ]),
        start_date: range.from,
        end_date: range.to,
      },
      accountId,
    );
    return rows.map((r) => {
      const m = (k: string) => pick(r, 'metrics', k);
      const objective = TIKTOK_TO_OBJECTIVE[str(m('objective_type'))] ?? 'traffic';
      const conversions = int(m('conversion'));
      const insight: InsightRecord = {
        campaignId: adGroup ? str(m('campaign_id')) : str(pick(r, 'dimensions', 'campaign_id')),
        campaignName: str(m('campaign_name')),
        objective,
        day: str(pick(r, 'dimensions', 'stat_time_day')).slice(0, 10),
        impressions: int(m('impressions')),
        reach: int(m('reach')),
        clicks: int(m('clicks')),
        landingPageViews: 0,
        engagements: 0,
        videoViews: int(m('video_play_actions')),
        thruplays: int(m('video_views_p100')),
        leads: objective === 'lead_generation' ? conversions : 0,
        purchases: objective === 'sales' ? conversions : 0,
        installs: objective === 'app_installs' ? conversions : 0,
        spendMicros: toMicros(m('spend')),
        // Purchase value needs a pixel value metric per advertiser setup; not mapped yet.
        revenueMicros: 0,
      };
      return {
        insight,
        adSetId: ad ? str(m('adgroup_id')) : str(pick(r, 'dimensions', 'adgroup_id')),
        adSetName: str(m('adgroup_name')),
        adId: str(pick(r, 'dimensions', 'ad_id')),
        adName: str(m('ad_name')),
      };
    });
  }

  async insights(
    token: string,
    accountId: string,
    range: { from: string; to: string },
  ): Promise<InsightRecord[]> {
    return (await this.report(token, accountId, range, 'campaign')).map((r) => r.insight);
  }

  async adSetInsights(
    token: string,
    accountId: string,
    range: { from: string; to: string },
  ): Promise<AdSetInsightRecord[]> {
    return (await this.report(token, accountId, range, 'adgroup')).map((r) => ({
      ...r.insight,
      adSetId: r.adSetId,
      adSetName: r.adSetName,
    }));
  }

  /** Daily insights per ad (data_level AUCTION_AD of the integrated report). */
  async adInsights(
    token: string,
    accountId: string,
    range: { from: string; to: string },
  ): Promise<AdLevelInsightRecord[]> {
    return (await this.report(token, accountId, range, 'ad')).map((r) => ({
      ...r.insight,
      adSetId: r.adSetId,
      adSetName: r.adSetName,
      adId: r.adId,
      adName: r.adName,
    }));
  }

  async structure(token: string, accountId: string): Promise<StructureEntity[]> {
    const q = { advertiser_id: accountId };
    const [campaigns, groups, ads] = [
      await this.pages(token, '/campaign/get/', q, accountId),
      await this.pages(token, '/adgroup/get/', q, accountId),
      await this.pages(token, '/ad/get/', q, accountId),
    ];
    const budget = (mode: unknown, v: unknown) =>
      str(mode) === 'BUDGET_MODE_DAY' ? toMicros(v) : null;
    return [
      ...campaigns.map((c) => ({
        level: 'campaign' as const,
        id: str(pick(c, 'campaign_id')),
        parentId: null,
        name: str(pick(c, 'campaign_name')),
        status: status(pick(c, 'operation_status')),
        dailyBudgetMicros: budget(pick(c, 'budget_mode'), pick(c, 'budget')),
        objective: TIKTOK_TO_OBJECTIVE[str(pick(c, 'objective_type'))] ?? null,
      })),
      ...groups.map((g) => ({
        level: 'ad_set' as const,
        id: str(pick(g, 'adgroup_id')),
        parentId: str(pick(g, 'campaign_id')),
        name: str(pick(g, 'adgroup_name')),
        status: status(pick(g, 'operation_status')),
        dailyBudgetMicros: budget(pick(g, 'budget_mode'), pick(g, 'budget')),
        objective: null,
      })),
      ...ads.map((a) => ({
        level: 'ad' as const,
        id: str(pick(a, 'ad_id')),
        parentId: str(pick(a, 'adgroup_id')),
        name: str(pick(a, 'ad_name')),
        status: status(pick(a, 'operation_status')),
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
    const path = { campaign: 'campaign', ad_set: 'adgroup', ad: 'ad' }[ref.level];
    const idsKey = { campaign: 'campaign_ids', ad_set: 'adgroup_ids', ad: 'ad_ids' }[ref.level];
    await this.http.post(`${this.base}/${path}/status/update/`, {
      headers: this.h(token),
      json: {
        advertiser_id: accountId,
        [idsKey]: [ref.id],
        operation_status: to === 'paused' ? 'DISABLE' : 'ENABLE',
      },
      rateKey: accountId,
      retrySafe: true,
    });
    return { applied: true };
  }

  async setDailyBudget(token: string, accountId: string, campaignId: string, amountMicros: number) {
    await this.http.post(`${this.base}/campaign/update/`, {
      headers: this.h(token),
      json: { advertiser_id: accountId, campaign_id: campaignId, budget: amountMicros / 1_000_000 },
      rateKey: accountId,
      retrySafe: true,
    });
    return { applied: true };
  }

  async createCampaign(
    token: string,
    accountId: string,
    spec: { name: string; objective: string; dailyBudgetMicros: number },
  ) {
    const r = await this.http.post(`${this.base}/campaign/create/`, {
      headers: this.h(token),
      json: {
        advertiser_id: accountId,
        campaign_name: spec.name,
        objective_type: OBJECTIVE_TO_TIKTOK[spec.objective] ?? 'TRAFFIC',
        budget_mode: 'BUDGET_MODE_DAY',
        budget: spec.dailyBudgetMicros / 1_000_000,
        operation_status: 'DISABLE',
      },
      rateKey: accountId,
    });
    return { externalId: requireString('tiktok', pick(r, 'data', 'campaign_id')) };
  }

  /** Objective of one campaign (needed to validate the ad group and resolve locations). */
  private async campaignObjective(token: string, accountId: string, campaignId: string) {
    const rows = await this.pages(
      token,
      '/campaign/get/',
      { advertiser_id: accountId, filtering: JSON.stringify({ campaign_ids: [campaignId] }) },
      accountId,
      1,
      10,
    );
    const objective = str(pick(rows[0], 'objective_type'));
    if (!objective)
      throw specInvalid('tiktok', 'CAMPAIGN_NOT_FOUND', 'campaign not found in this ad account');
    return objective;
  }

  /** ISO country codes → TikTok location ids available for the placement and objective. */
  async locationIds(token: string, accountId: string, objective: string, countries: string[]) {
    const r = await this.http.get(`${this.base}/tool/region/`, {
      headers: this.h(token),
      query: {
        advertiser_id: accountId,
        placements: JSON.stringify(['PLACEMENT_PANGLE']),
        objective_type: objective,
        level_range: 'TO_COUNTRY',
      },
      rateKey: accountId,
    });
    const byCode = new Map<string, string>();
    for (const l of arr(pick(r, 'data', 'region_info')))
      if (str(pick(l, 'level')) === 'COUNTRY')
        byCode.set(str(pick(l, 'region_code')).toUpperCase(), str(pick(l, 'location_id')));
    const missing = countries.filter((c) => !byCode.has(c.toUpperCase()));
    if (missing.length)
      throw specInvalid(
        'tiktok',
        'LOCATION_UNAVAILABLE',
        `not available for this placement and objective: ${missing.join(', ')}`,
      );
    return countries.map((c) => byCode.get(c.toUpperCase()) ?? '');
  }

  async createAdSet(token: string, accountId: string, spec: AdSetSpec) {
    const goal = TIKTOK_GOALS[spec.optimizationGoal];
    if (!goal)
      throw notSupported(
        'tiktok',
        `the "${spec.optimizationGoal}" goal for image ads (use link clicks or leads)`,
      );
    const objective = await this.campaignObjective(token, accountId, spec.campaignId);
    if (objective !== goal.objective)
      throw specInvalid(
        'tiktok',
        'OBJECTIVE_MISMATCH',
        `a "${spec.optimizationGoal}" ad group needs a ${goal.objective} campaign`,
      );
    const ages = tiktokAgeGroups(spec.ageMin, spec.ageMax);
    if (!ages.length)
      throw specInvalid('tiktok', 'AGE_RANGE', 'the age range must include ages 18 or over');
    const locations = await this.locationIds(token, accountId, objective, spec.countries);
    const r = await this.http.post(`${this.base}/adgroup/create/`, {
      headers: this.h(token),
      json: {
        advertiser_id: accountId,
        campaign_id: spec.campaignId,
        adgroup_name: spec.name.slice(0, 512),
        promotion_type: goal.promotion,
        ...(goal.target ? { promotion_target_type: goal.target } : {}),
        placement_type: 'PLACEMENT_TYPE_NORMAL',
        placements: ['PLACEMENT_PANGLE'],
        location_ids: locations,
        age_groups: ages,
        budget_mode: 'BUDGET_MODE_DAY',
        budget: spec.dailyBudgetMicros / 1_000_000,
        schedule_type: 'SCHEDULE_FROM_NOW',
        schedule_start_time: tiktokTime(spec.startTime ? new Date(spec.startTime) : new Date()),
        optimization_goal: goal.goal,
        billing_event: goal.billing,
        bid_type: 'BID_TYPE_NO_BID',
        pacing: 'PACING_MODE_SMOOTH',
        operation_status: 'DISABLE',
      },
      rateKey: accountId,
    });
    return { externalId: requireString('tiktok', pick(r, 'data', 'adgroup_id')) };
  }

  async uploadMedia(token: string, accountId: string, media: MediaUpload) {
    const form = new FormData();
    form.append('advertiser_id', accountId);
    form.append('upload_type', 'UPLOAD_BY_FILE');
    form.append('image_signature', createHash('md5').update(media.bytes).digest('hex'));
    form.append(
      'image_file',
      new Blob([new Uint8Array(media.bytes)], { type: media.mimeType }),
      media.fileName,
    );
    const r = await this.http.post(`${this.base}/file/image/ad/upload/`, {
      headers: this.h(token),
      body: form,
      rateKey: accountId,
    });
    return { mediaRef: requireString('tiktok', pick(r, 'data', 'image_id')) };
  }

  async createAd(token: string, accountId: string, spec: AdSpec) {
    if (!spec.identityId)
      throw specInvalid(
        'tiktok',
        'IDENTITY_REQUIRED',
        'set the custom identity (display name) for this connection first',
      );
    const text = spec.primaryText.trim() || spec.headline.trim();
    if (!text || text.length > 100)
      throw specInvalid('tiktok', 'AD_TEXT_LENGTH', 'ad text must be 1-100 characters');
    const r = await this.http.post(`${this.base}/ad/create/`, {
      headers: this.h(token),
      json: {
        advertiser_id: accountId,
        adgroup_id: spec.adSetId,
        creatives: [
          {
            ad_name: spec.name.slice(0, 512),
            identity_type: 'CUSTOMIZED_USER',
            identity_id: spec.identityId,
            ad_format: 'SINGLE_IMAGE',
            image_ids: [spec.mediaRef],
            ad_text: text,
            call_to_action: TIKTOK_CTA[spec.callToAction],
            landing_page_url: spec.linkUrl,
            operation_status: 'DISABLE',
          },
        ],
      },
      rateKey: accountId,
    });
    return { externalId: requireString('tiktok', arr(pick(r, 'data', 'ad_ids'))[0]) };
  }

  /**
   * Instant Form leads: one download task per published form (/page/lead/task/), polled until
   * it succeeds, then the CSV is downloaded and filtered by creation time. Zip outputs (very
   * large forms) are skipped and reported by the caller as a partial sync.
   */
  async leads(token: string, accountId: string, since: Date): Promise<LeadRecord[]> {
    const forms = await this.pages(
      token,
      '/page/get/',
      { advertiser_id: accountId, business_type: 'LEAD_GEN', status: 'PUBLISHED' },
      accountId,
      5,
      100,
    );
    const out: LeadRecord[] = [];
    for (const form of forms.slice(0, 20)) {
      const pageId = str(pick(form, 'page_id'));
      if (!pageId) continue;
      const task = (taskId?: string) =>
        this.http.post(`${this.base}/page/lead/task/`, {
          headers: this.h(token),
          json: {
            advertiser_id: accountId,
            page_id: pageId,
            ...(taskId ? { task_id: taskId } : {}),
          },
          rateKey: accountId,
          ...(taskId ? { retrySafe: true } : {}),
        });
      const created = await task();
      const taskId = requireString('tiktok', pick(created, 'data', 'task_id'));
      let done: unknown = created;
      for (let i = 0; i < 10 && str(pick(done, 'data', 'status')) !== 'SUCCEED'; i++) {
        if (str(pick(done, 'data', 'status')) === 'FAILED') break;
        await this.sleep(2000);
        done = await task(taskId);
      }
      if (str(pick(done, 'data', 'status')) !== 'SUCCEED') continue;
      if (str(pick(done, 'data', 'file_type')) !== 'csv') continue;
      const csv = await this.http.get<string>(`${this.base}/page/lead/task/download/`, {
        headers: this.h(token),
        query: { advertiser_id: accountId, task_id: taskId },
        rateKey: accountId,
        rawText: true,
      });
      if (typeof csv !== 'string') continue;
      for (const lead of parseTikTokLeadCsv(csv))
        if (Date.parse(lead.createdAt) > since.getTime()) out.push({ ...lead, formId: pageId });
    }
    return out;
  }
}
