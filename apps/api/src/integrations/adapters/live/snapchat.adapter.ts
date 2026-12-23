import { AdApiError, AdHttp, int, type ErrorClassifier } from '../../http/ad-http.js';
import type {
  AdSetInsightRecord,
  AdAccount,
  AdapterCapabilities,
  AdPlatformAdapter,
  AdSetSpec,
  AdSpec,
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
  pick,
  requireString,
  str,
  type AdAppConfig,
  type LiveAdapterDeps,
} from './common.js';

export const SNAPCHAT_HOSTS = ['adsapi.snapchat.com', 'accounts.snapchat.com'] as const;
const SCOPE = 'snapchat-marketing-api';

const GOAL_TO_SNAP: Record<OptimizationGoal, string> = {
  reach: 'IMPRESSIONS',
  link_clicks: 'SWIPES',
  leads: 'PIXEL_SIGNUP',
  conversions: 'PIXEL_PURCHASE',
  video_views: 'VIDEO_VIEWS',
  app_installs: 'APP_INSTALLS',
};

export const snapClassify: ErrorClassifier = (status, body) => {
  const code = str(pick(body, 'error_code')) || undefined;
  if (status === 401) return { kind: 'auth', ...(code ? { code } : {}) };
  if (status === 403) return { kind: 'permission', ...(code ? { code } : {}) };
  if (status === 429) return { kind: 'rate_limit' };
  if (status >= 500) return { kind: 'transient' };
  if (status >= 400) return { kind: 'invalid', ...(code ? { code } : {}) };
  if (str(pick(body, 'request_status')) === 'ERROR')
    return { kind: 'invalid', ...(code ? { code } : {}) };
  return null;
};

const status = (s: unknown): EntityStatus => {
  const v = str(s);
  if (v === 'ACTIVE') return 'active';
  if (v === 'PAUSED') return 'paused';
  return 'other';
};

/** "+03:00" style offset of an IANA zone at a local date (Snapchat stats need zone-aligned times). */
export function zoneOffset(timeZone: string, date: string): string {
  try {
    const part = new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'longOffset' })
      .formatToParts(new Date(`${date}T12:00:00Z`))
      .find((p) => p.type === 'timeZoneName')?.value;
    const m = /GMT([+-]\d{2}:\d{2})/.exec(part ?? '');
    return m?.[1] ?? '+00:00';
  } catch {
    return '+00:00';
  }
}

const nextDay = (d: string) =>
  new Date(Date.parse(`${d}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

/** Result of a batch create/update: first entity or a typed error. */
function first(platform: string, r: unknown, key: string, entity: string): Record<string, unknown> {
  const item = arr(pick(r, key))[0];
  if (str(pick(item, 'sub_request_status')) !== 'SUCCESS')
    throw new AdApiError(
      platform,
      'invalid',
      undefined,
      str(pick(item, 'sub_request_error_reason')).slice(0, 60) || undefined,
    );
  const e = pick(item, entity);
  if (!e || typeof e !== 'object') throw new AdApiError(platform, 'transient');
  return e as Record<string, unknown>;
}

/**
 * Snapchat Marketing API adapter. Live mode: contract-tested against documented response
 * shapes, NOT verified against a live ad account. OAuth 2.0 authorization code with the client
 * secret on the server; access tokens are short-lived and refreshed with the refresh token.
 * Updates on Snapchat replace the whole entity, so status/budget changes read the entity first.
 */
export class SnapchatAdapter implements AdPlatformAdapter {
  readonly platform = 'snapchat' as const;
  readonly mode = 'live' as const;
  readonly capabilities: AdapterCapabilities = {
    leads: false,
    budgetLevel: 'ad_set',
    requiresIdentity: true,
  };
  readonly http: AdHttp;
  private readonly base: string;
  private readonly zones = new Map<string, string>();

  constructor(
    private readonly app: AdAppConfig,
    deps: LiveAdapterDeps = {},
  ) {
    this.http = new AdHttp({
      platform: 'snapchat',
      hosts: SNAPCHAT_HOSTS,
      classify: snapClassify,
      ...(deps.fetch ? { fetch: deps.fetch } : {}),
      ...(deps.sleep ? { sleep: deps.sleep } : {}),
      timeoutMs: deps.timeoutMs ?? 30_000,
    });
    this.base = `https://adsapi.snapchat.com/${app.apiVersion}`;
  }

  authorizeUrl(p: { state: string; codeChallenge: string; redirectUri: string }): string {
    const u = new URL('https://accounts.snapchat.com/login/oauth2/authorize');
    u.searchParams.set('client_id', this.app.clientId);
    u.searchParams.set('redirect_uri', p.redirectUri);
    u.searchParams.set('response_type', 'code');
    u.searchParams.set('scope', SCOPE);
    u.searchParams.set('state', p.state);
    return u.toString();
  }

  private async token(form: Record<string, string>): Promise<TokenSet> {
    const r = await this.http.post('https://accounts.snapchat.com/login/oauth2/access_token', {
      form: { client_id: this.app.clientId, client_secret: this.app.clientSecret, ...form },
    });
    const refresh = str(pick(r, 'refresh_token'));
    const exp = int(pick(r, 'expires_in'));
    return {
      accessToken: requireString('snapchat', pick(r, 'access_token')),
      ...(refresh ? { refreshToken: refresh } : {}),
      ...(exp ? { expiresInSec: exp } : {}),
      scopes: str(pick(r, 'scope') ?? SCOPE)
        .split(/[ ,]+/)
        .filter(Boolean),
    };
  }

  exchangeCode(p: { code: string; redirectUri: string }): Promise<TokenSet> {
    return this.token({
      grant_type: 'authorization_code',
      code: p.code,
      redirect_uri: p.redirectUri,
    });
  }

  refresh(refreshToken: string): Promise<TokenSet> {
    return this.token({ grant_type: 'refresh_token', refresh_token: refreshToken });
  }

  private h(token: string) {
    return { Authorization: `Bearer ${token}` };
  }

  /** Follows `paging.next_link` (same host only). */
  private async list(token: string, path: string, key: string, entity: string, rateKey: string) {
    const out: Record<string, unknown>[] = [];
    let url: string | null = `${this.base}${path}`;
    for (let i = 0; url && i < 50; i++) {
      const r: unknown = await this.http.get(url, { headers: this.h(token), rateKey });
      for (const item of arr(pick(r, key))) {
        const e = pick(item, entity);
        if (e && typeof e === 'object') out.push(e as Record<string, unknown>);
      }
      const next = str(pick(r, 'paging', 'next_link'));
      url = next ? this.http.checkUrl(next).toString() : null;
    }
    return out;
  }

  async accounts(token: string): Promise<AdAccount[]> {
    const r = await this.http.get(`${this.base}/me/organizations`, {
      headers: this.h(token),
      query: { with_ad_accounts: 'true' },
    });
    const out: AdAccount[] = [];
    for (const o of arr(pick(r, 'organizations')))
      for (const a of arr(pick(o, 'organization', 'ad_accounts'))) {
        if (str(pick(a, 'status')) !== 'ACTIVE') continue;
        const id = str(pick(a, 'id'));
        const tz = str(pick(a, 'timezone'));
        if (tz) this.zones.set(id, tz);
        out.push({ id, name: str(pick(a, 'name')), currency: str(pick(a, 'currency')) });
      }
    return out;
  }

  private async zone(token: string, accountId: string): Promise<string> {
    const z = this.zones.get(accountId);
    if (z) return z;
    const r = await this.http.get(`${this.base}/adaccounts/${encodeURIComponent(accountId)}`, {
      headers: this.h(token),
      rateKey: accountId,
    });
    const tz = str(pick(arr(pick(r, 'adaccounts'))[0], 'adaccount', 'timezone')) || 'UTC';
    this.zones.set(accountId, tz);
    return tz;
  }

  async insights(
    token: string,
    accountId: string,
    range: { from: string; to: string },
  ): Promise<InsightRecord[]> {
    const tz = await this.zone(token, accountId);
    const end = nextDay(range.to);
    const names = new Map(
      (
        await this.list(
          token,
          `/adaccounts/${accountId}/campaigns`,
          'campaigns',
          'campaign',
          accountId,
        )
      ).map((c) => [str(c['id']), str(c['name'])]),
    );
    const r = await this.http.get(
      `${this.base}/adaccounts/${encodeURIComponent(accountId)}/stats`,
      {
        headers: this.h(token),
        rateKey: accountId,
        query: {
          granularity: 'DAY',
          breakdown: 'campaign',
          fields: SNAP_FIELDS,
          start_time: `${range.from}T00:00:00.000${zoneOffset(tz, range.from)}`,
          end_time: `${end}T00:00:00.000${zoneOffset(tz, end)}`,
        },
      },
    );
    return breakdownRows(r, 'campaign').map(({ id, t }) => snapRow(id, names.get(id) ?? id, t));
  }

  /**
   * Ad squad (audience) rows. Snapchat offers the `adsquad` breakdown only on the campaign stats
   * endpoint (Measurement guide), so this reads up to 50 campaigns of the account one by one.
   */
  async adSetInsights(
    token: string,
    accountId: string,
    range: { from: string; to: string },
  ): Promise<AdSetInsightRecord[]> {
    const tz = await this.zone(token, accountId);
    const end = nextDay(range.to);
    const campaigns = await this.list(
      token,
      `/adaccounts/${accountId}/campaigns`,
      'campaigns',
      'campaign',
      accountId,
    );
    const squads = new Map(
      (
        await this.list(
          token,
          `/adaccounts/${accountId}/adsquads`,
          'adsquads',
          'adsquad',
          accountId,
        )
      ).map((q) => [str(q['id']), str(q['name'])]),
    );
    const out: AdSetInsightRecord[] = [];
    for (const c of campaigns.slice(0, 50)) {
      const campaignId = str(c['id']);
      if (!campaignId || str(c['status']) === 'DELETED') continue;
      const r = await this.http.get(
        `${this.base}/campaigns/${encodeURIComponent(campaignId)}/stats`,
        {
          headers: this.h(token),
          rateKey: accountId,
          query: {
            granularity: 'DAY',
            breakdown: 'adsquad',
            omit_empty: 'true',
            fields: SNAP_FIELDS,
            start_time: `${range.from}T00:00:00.000${zoneOffset(tz, range.from)}`,
            end_time: `${end}T00:00:00.000${zoneOffset(tz, end)}`,
          },
        },
      );
      for (const { id, t } of breakdownRows(r, 'adsquad'))
        out.push({
          ...snapRow(campaignId, str(c['name']) || campaignId, t),
          adSetId: id,
          adSetName: squads.get(id) ?? id,
        });
    }
    return out;
  }

  async structure(token: string, accountId: string): Promise<StructureEntity[]> {
    const [campaigns, squads, ads] = [
      await this.list(
        token,
        `/adaccounts/${accountId}/campaigns`,
        'campaigns',
        'campaign',
        accountId,
      ),
      await this.list(token, `/adaccounts/${accountId}/adsquads`, 'adsquads', 'adsquad', accountId),
      await this.list(token, `/adaccounts/${accountId}/ads`, 'ads', 'ad', accountId),
    ];
    const budget = (v: unknown) => (v === undefined || v === null ? null : int(v));
    return [
      ...campaigns.map((c) => ({
        level: 'campaign' as const,
        id: str(c['id']),
        parentId: null,
        name: str(c['name']),
        status: status(c['status']),
        dailyBudgetMicros: budget(c['daily_budget_micro']),
        objective: null,
      })),
      ...squads.map((s) => ({
        level: 'ad_set' as const,
        id: str(s['id']),
        parentId: str(s['campaign_id']),
        name: str(s['name']),
        status: status(s['status']),
        dailyBudgetMicros: budget(s['daily_budget_micro']),
        objective: null,
      })),
      ...ads.map((a) => ({
        level: 'ad' as const,
        id: str(a['id']),
        parentId: str(a['ad_squad_id']),
        name: str(a['name']),
        status: status(a['status']),
        dailyBudgetMicros: null,
        objective: null,
      })),
    ];
  }

  /** Read-modify-write of one entity (Snapchat PUT replaces the whole object). */
  private async update(
    token: string,
    accountId: string,
    level: EntityLevel,
    id: string,
    change: Record<string, unknown>,
  ) {
    const routes: Record<EntityLevel, [string, string, string, string, string]> = {
      campaign: ['campaigns', 'campaigns', 'campaign', 'ad_account_id', 'adaccounts'],
      ad_set: ['adsquads', 'adsquads', 'adsquad', 'campaign_id', 'campaigns'],
      ad: ['ads', 'ads', 'ad', 'ad_squad_id', 'adsquads'],
    };
    const [path, key, entity, parentKey, parentPath] = routes[level];
    const r = await this.http.get(`${this.base}/${path}/${encodeURIComponent(id)}`, {
      headers: this.h(token),
      rateKey: accountId,
    });
    const current = pick(arr(pick(r, key))[0], entity);
    if (!current || typeof current !== 'object') throw new AdApiError('snapchat', 'invalid');
    const parent = str((current as Record<string, unknown>)[parentKey]);
    const res = await this.http.request(
      'PUT',
      `${this.base}/${parentPath}/${encodeURIComponent(parent)}/${path}`,
      {
        headers: this.h(token),
        json: { [key]: [{ ...(current as Record<string, unknown>), ...change }] },
        rateKey: accountId,
        retrySafe: true,
      },
    );
    first('snapchat', res, key, entity);
    return { applied: true };
  }

  setStatus(
    token: string,
    accountId: string,
    ref: { level: EntityLevel; id: string },
    to: 'paused' | 'active',
  ) {
    return this.update(token, accountId, ref.level, ref.id, {
      status: to === 'paused' ? 'PAUSED' : 'ACTIVE',
    });
  }

  setDailyBudget(token: string, accountId: string, campaignId: string, amountMicros: number) {
    return this.update(token, accountId, 'campaign', campaignId, {
      daily_budget_micro: amountMicros,
    });
  }

  async createCampaign(
    token: string,
    accountId: string,
    spec: { name: string; objective: string; dailyBudgetMicros: number },
  ) {
    const r = await this.http.post(
      `${this.base}/adaccounts/${encodeURIComponent(accountId)}/campaigns`,
      {
        headers: this.h(token),
        json: {
          campaigns: [
            {
              name: spec.name,
              ad_account_id: accountId,
              status: 'PAUSED',
              start_time: new Date().toISOString(),
              daily_budget_micro: spec.dailyBudgetMicros,
            },
          ],
        },
        rateKey: accountId,
      },
    );
    return {
      externalId: requireString('snapchat', first('snapchat', r, 'campaigns', 'campaign')['id']),
    };
  }

  async createAdSet(token: string, accountId: string, spec: AdSetSpec) {
    const r = await this.http.post(
      `${this.base}/campaigns/${encodeURIComponent(spec.campaignId)}/adsquads`,
      {
        headers: this.h(token),
        json: {
          adsquads: [
            {
              campaign_id: spec.campaignId,
              name: spec.name,
              type: 'SNAP_ADS',
              placement_v2: { config: 'AUTOMATIC' },
              optimization_goal: GOAL_TO_SNAP[spec.optimizationGoal],
              bid_strategy: 'AUTO_BID',
              billing_event: 'IMPRESSION',
              daily_budget_micro: spec.dailyBudgetMicros,
              status: 'PAUSED',
              start_time: spec.startTime ?? new Date().toISOString(),
              targeting: {
                geos: spec.countries.map((c) => ({ country_code: c.toLowerCase() })),
                demographics: [{ min_age: String(spec.ageMin), max_age: String(spec.ageMax) }],
              },
            },
          ],
        },
        rateKey: accountId,
      },
    );
    return {
      externalId: requireString('snapchat', first('snapchat', r, 'adsquads', 'adsquad')['id']),
    };
  }

  async uploadMedia(token: string, accountId: string, media: MediaUpload) {
    const created = await this.http.post(
      `${this.base}/adaccounts/${encodeURIComponent(accountId)}/media`,
      {
        headers: this.h(token),
        json: { media: [{ name: media.fileName, type: 'IMAGE', ad_account_id: accountId }] },
        rateKey: accountId,
      },
    );
    const id = requireString('snapchat', first('snapchat', created, 'media', 'media')['id']);
    const form = new FormData();
    form.append(
      'file',
      new Blob([new Uint8Array(media.bytes)], { type: media.mimeType }),
      media.fileName,
    );
    await this.http.post(`${this.base}/media/${encodeURIComponent(id)}/upload`, {
      headers: this.h(token),
      body: form,
      rateKey: accountId,
    });
    return { mediaRef: id };
  }

  async createAd(token: string, accountId: string, spec: AdSpec) {
    if (!spec.identityId)
      throw Object.assign(new AdApiError('snapchat', 'invalid'), {
        message: 'snapchat: a public profile must be selected for this connection.',
      });
    const creative = await this.http.post(
      `${this.base}/adaccounts/${encodeURIComponent(accountId)}/creatives`,
      {
        headers: this.h(token),
        json: {
          creatives: [
            {
              ad_account_id: accountId,
              name: `${spec.name} — creative`,
              type: 'WEB_VIEW',
              headline: spec.headline.slice(0, 34),
              shareable: true,
              top_snap_media_id: spec.mediaRef,
              call_to_action: spec.callToAction,
              web_view_properties: { url: spec.linkUrl },
              profile_properties: { profile_id: spec.identityId },
            },
          ],
        },
        rateKey: accountId,
      },
    );
    const creativeId = requireString(
      'snapchat',
      first('snapchat', creative, 'creatives', 'creative')['id'],
    );
    const ad = await this.http.post(
      `${this.base}/adsquads/${encodeURIComponent(spec.adSetId)}/ads`,
      {
        headers: this.h(token),
        json: {
          ads: [
            {
              ad_squad_id: spec.adSetId,
              creative_id: creativeId,
              name: spec.name,
              type: 'REMOTE_WEBPAGE',
              status: 'PAUSED',
            },
          ],
        },
        rateKey: accountId,
      },
    );
    return { externalId: requireString('snapchat', first('snapchat', ad, 'ads', 'ad')['id']) };
  }

  /**
   * Snapchat delivers Lead Generation form submissions only by webhook ("Webhook Integrations",
   * Lead Generation Ads Guide): there is no endpoint to pull them. `leads()` therefore stays
   * unsupported; `subscribeLeadWebhook` registers one webhook per form instead and returns the
   * ad-account HMAC secret used to verify deliveries (see parseSnapLeadWebhook).
   */
  leads(): Promise<LeadRecord[]> {
    return Promise.reject(
      notSupported('snapchat', 'pulling leads (Snapchat pushes them by webhook)'),
    );
  }

  async subscribeLeadWebhook(token: string, accountId: string, webhookUrl: string) {
    const forms = await this.list(
      token,
      `/adaccounts/${encodeURIComponent(accountId)}/lead_generation_forms`,
      'lead_generation_forms',
      'lead_generation_form',
      accountId,
    );
    let secret = '';
    let count = 0;
    for (const form of forms.slice(0, 100)) {
      const formId = str(form['id']);
      if (!formId) continue;
      const existing = await this.http.get(
        `${this.base}/lead_gen/forms/${encodeURIComponent(formId)}/integrations`,
        { headers: this.h(token), query: { partner_type: 'PUBLIC_WEBHOOK' }, rateKey: accountId },
      );
      // Snap allows one webhook integration per form; one pointing elsewhere is left alone.
      const taken = arr(pick(existing, 'partnerIntegrations')).some(
        (i) => str(pick(i, 'genericWebhookHandlerInfo', 'webhookUrl')) !== '',
      );
      if (taken) continue;
      const r = await this.http.post(`${this.base}/lead_gen/integrations/public_webhook`, {
        headers: this.h(token),
        json: { webhook_integrations: [{ form_id: formId, webhook_url: webhookUrl }] },
        rateKey: accountId,
      });
      const integration = pick(arr(pick(r, 'webhookIntegrations'))[0], 'webhookIntegration');
      secret = str(pick(integration, 'hmacSecret')) || secret;
      count++;
    }
    if (count && !secret)
      throw new AdApiError('snapchat', 'transient', undefined, 'NO_HMAC_SECRET');
    return { forms: count, secret };
  }
}

/** Contact and attribution fields of a Snapchat lead webhook body (attribute table, docs). */
export function parseSnapLeadWebhook(body: unknown): LeadRecord | null {
  if (!body || typeof body !== 'object') return null;
  const b = body as Record<string, unknown>;
  const id = str(b['lead_id']);
  if (!id) return null;
  const t = str(b['create_time']);
  const created = /^\d{10,}$/.test(t) ? new Date(Number(t)) : new Date(t);
  const skip = new Set([
    'lead_id',
    'create_time',
    'form_id',
    'form_name',
    'ad_account_id',
    'campaign_id',
    'campaign_name',
    'ad_id',
    'ad_name',
    'ad_squad_id',
    'ad_squad_name',
  ]);
  const fields: Record<string, string> = {};
  for (const [k, v] of Object.entries(b))
    if (!skip.has(k) && typeof v === 'string' && v.trim() && /^[a-z0-9_]{1,40}$/.test(k))
      fields[k] = v.trim().slice(0, 500);
  return {
    externalId: id,
    createdAt: Number.isNaN(created.getTime()) ? new Date().toISOString() : created.toISOString(),
    campaignId: str(b['campaign_id']) || null,
    adId: str(b['ad_id']) || null,
    formId: str(b['form_id']) || null,
    fields,
  };
}

const SNAP_FIELDS =
  'impressions,swipes,spend,video_views,view_completion,conversion_purchases,conversion_purchases_value,conversion_sign_ups';

/** `[{ id, t }]` for each entity and day of a stats response broken down by `key`. */
function breakdownRows(r: unknown, key: 'campaign' | 'adsquad') {
  const series =
    arr(pick(r, 'timeseries_stats'))[0] !== undefined
      ? pick(arr(pick(r, 'timeseries_stats'))[0], 'timeseries_stat')
      : pick(arr(pick(r, 'total_stats'))[0], 'total_stat');
  return arr(pick(series, 'breakdown_stats', key)).flatMap((e) =>
    arr(pick(e, 'timeseries')).map((t) => ({ id: str(pick(e, 'id')), t })),
  );
}

function snapRow(campaignId: string, campaignName: string, t: unknown): InsightRecord {
  const s = (k: string) => int(pick(t, 'stats', k));
  const purchases = s('conversion_purchases');
  const signUps = s('conversion_sign_ups');
  return {
    campaignId,
    campaignName,
    objective: purchases > 0 ? 'sales' : signUps > 0 ? 'lead_generation' : 'traffic',
    day: str(pick(t, 'start_time')).slice(0, 10),
    impressions: s('impressions'),
    reach: 0,
    clicks: s('swipes'),
    landingPageViews: 0,
    engagements: 0,
    videoViews: s('video_views'),
    thruplays: s('view_completion'),
    leads: signUps,
    purchases,
    installs: 0,
    spendMicros: s('spend'), // Snapchat reports spend in micro-currency
    revenueMicros: s('conversion_purchases_value'),
  };
}
