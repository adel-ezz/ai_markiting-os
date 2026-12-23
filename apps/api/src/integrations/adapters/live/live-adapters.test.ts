/**
 * Contract tests for the live ad-platform adapters. A stub `fetch` stands in for each platform:
 * the tests assert the requests the adapters send (host, path, method, headers, body) and how
 * they map documented response shapes. They do NOT prove the platforms accept these requests;
 * that needs a live developer account (docs/INTEGRATIONS.md, "Activation").
 */
import { describe, expect, it } from 'vitest';
import type { FetchLike } from '../../http/ad-http.js';
import { GoogleAdsAdapter } from './google.adapter.js';
import { MetaAdapter } from './meta.adapter.js';
import { parseSnapLeadWebhook, SnapchatAdapter, zoneOffset } from './snapchat.adapter.js';
import { TikTokAdapter } from './tiktok.adapter.js';

interface Call {
  method: string;
  url: URL;
  headers: Record<string, string>;
  body: unknown;
}
interface Route {
  method: string;
  path: RegExp;
  reply: unknown;
  status?: number;
  once?: boolean;
  /** Reply with this non-JSON body instead (e.g. a CSV download). */
  text?: string;
}

function stub(routes: Route[]) {
  const calls: Call[] = [];
  const fetch: FetchLike = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input.toString());
    const method = init?.method ?? 'GET';
    const raw = init?.body;
    let body: unknown = raw;
    if (typeof raw === 'string') {
      try {
        body = JSON.parse(raw);
      } catch {
        body = Object.fromEntries(new URLSearchParams(raw));
      }
    }
    const call = { method, url, headers: (init?.headers ?? {}) as Record<string, string>, body };
    calls.push(call);
    const i = routes.findIndex((r) => r.method === method && r.path.test(url.pathname));
    const route = routes[i];
    if (!route) return Promise.resolve(new Response('{"error":"no route"}', { status: 404 }));
    if (route.once) routes.splice(i, 1);
    if (route.text !== undefined)
      return Promise.resolve(
        new Response(route.text, { status: 200, headers: { 'content-type': 'text/csv' } }),
      );
    const payload: unknown =
      typeof route.reply === 'function' ? (route.reply as (c: Call) => unknown)(call) : route.reply;
    return Promise.resolve(
      new Response(JSON.stringify(payload), {
        status: route.status ?? 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
  };
  return { fetch, calls };
}

const deps = (fetch: FetchLike) => ({
  fetch,
  sleep: (ms: number) => new Promise<void>((r) => setTimeout(r, Math.min(ms, 1))),
});
const app = { clientId: 'app-1', clientSecret: 'shh-secret', apiVersion: 'v24.0' };
const png = { fileName: 'a.png', mimeType: 'image/png' as const, bytes: Buffer.from([1, 2, 3]) };

describe('MetaAdapter (Graph API)', () => {
  it('builds the OAuth dialog URL without the app secret', () => {
    const url = new URL(
      new MetaAdapter(app).authorizeUrl({
        state: 's',
        codeChallenge: 'c',
        redirectUri: 'https://amos.test/cb',
      }),
    );
    expect(url.host).toBe('www.facebook.com');
    expect(url.pathname).toBe('/v24.0/dialog/oauth');
    expect(url.searchParams.get('client_id')).toBe('app-1');
    expect(url.searchParams.get('scope')).toContain('ads_management');
    expect(url.toString()).not.toContain('shh-secret');
  });

  it('exchanges the code for a long-lived token used as its own refresh token', async () => {
    const { fetch, calls } = stub([
      { method: 'GET', path: /oauth\/access_token$/, reply: { access_token: 'short' }, once: true },
      {
        method: 'GET',
        path: /oauth\/access_token$/,
        reply: { access_token: 'long', expires_in: 5_184_000 },
      },
    ]);
    const t = await new MetaAdapter(app, deps(fetch)).exchangeCode({
      code: 'c1',
      redirectUri: 'https://amos.test/cb',
    });
    expect(t).toMatchObject({ accessToken: 'long', refreshToken: 'long', expiresInSec: 5_184_000 });
    expect(calls[0]?.url.searchParams.get('code')).toBe('c1');
    expect(calls[1]?.url.searchParams.get('grant_type')).toBe('fb_exchange_token');
    expect(calls[1]?.url.searchParams.get('fb_exchange_token')).toBe('short');
  });

  it('lists active ad accounts across pages and refuses off-host paging links', async () => {
    const { fetch, calls } = stub([
      {
        method: 'GET',
        path: /\/me\/adaccounts$/,
        once: true,
        reply: {
          data: [
            { id: 'act_1', name: 'One', currency: 'USD', account_status: 1 },
            { id: 'act_2', name: 'Disabled', currency: 'USD', account_status: 2 },
          ],
          paging: { next: 'https://graph.facebook.com/v24.0/me/adaccounts?after=x' },
        },
      },
      {
        method: 'GET',
        path: /\/me\/adaccounts$/,
        reply: { data: [{ id: 'act_3', name: 'Three', currency: 'JPY', account_status: 1 }] },
      },
    ]);
    const meta = new MetaAdapter(app, deps(fetch));
    expect(await meta.accounts('tok')).toEqual([
      { id: 'act_1', name: 'One', currency: 'USD' },
      { id: 'act_3', name: 'Three', currency: 'JPY' },
    ]);
    expect(calls[0]?.headers['Authorization']).toBe('Bearer tok');
    expect(calls[0]?.url.searchParams.has('access_token')).toBe(false); // token only in header

    const evil = stub([
      {
        method: 'GET',
        path: /\/me\/adaccounts$/,
        reply: { data: [], paging: { next: 'https://evil.test/steal' } },
      },
    ]);
    await expect(new MetaAdapter(app, deps(evil.fetch)).accounts('tok')).rejects.toMatchObject({
      kind: 'egress',
    });
    expect(evil.calls.every((c) => c.url.host === 'graph.facebook.com')).toBe(true);
  });

  it('maps daily campaign insights including actions and purchase value', async () => {
    const { fetch, calls } = stub([
      {
        method: 'GET',
        path: /\/act_1\/insights$/,
        reply: {
          data: [
            {
              campaign_id: 'c1',
              campaign_name: 'Leads',
              objective: 'OUTCOME_LEADS',
              date_start: '2026-12-01',
              impressions: '1000',
              reach: '800',
              clicks: '50',
              inline_link_clicks: '40',
              spend: '12.34',
              actions: [
                { action_type: 'lead', value: '7' },
                { action_type: 'landing_page_view', value: '30' },
              ],
              action_values: [{ action_type: 'purchase', value: '99.5' }],
            },
          ],
        },
      },
    ]);
    const rows = await new MetaAdapter(app, deps(fetch)).insights('tok', 'act_1', {
      from: '2026-12-01',
      to: '2026-12-01',
    });
    expect(rows[0]).toMatchObject({
      campaignId: 'c1',
      objective: 'lead_generation',
      day: '2026-12-01',
      impressions: 1000,
      clicks: 40,
      leads: 7,
      landingPageViews: 30,
      spendMicros: 12_340_000,
      revenueMicros: 99_500_000,
    });
    expect(calls[0]?.url.searchParams.get('time_range')).toBe(
      JSON.stringify({ since: '2026-12-01', until: '2026-12-01' }),
    );
  });

  it('sends status and budget changes in minor units of the account currency', async () => {
    const { fetch, calls } = stub([
      { method: 'GET', path: /\/act_9$/, reply: { currency: 'JPY' } },
      { method: 'POST', path: /\/v24\.0\/\d+$/, reply: { success: true } },
    ]);
    const meta = new MetaAdapter(app, deps(fetch));
    expect(await meta.setStatus('tok', 'act_9', { level: 'ad_set', id: '555' }, 'paused')).toEqual({
      applied: true,
    });
    expect(calls[0]).toMatchObject({ method: 'POST', body: { status: 'PAUSED' } });
    await meta.setDailyBudget('tok', 'act_9', '777', 5_000_000_000); // ¥5,000
    expect(calls.at(-1)?.body).toEqual({ daily_budget: '5000' });
  });

  it('creates campaigns, ad sets and ads PAUSED', async () => {
    const { fetch, calls } = stub([
      { method: 'GET', path: /\/act_1$/, reply: { currency: 'USD' } },
      { method: 'POST', path: /\/act_1\/campaigns$/, reply: { id: 'c-new' } },
      { method: 'POST', path: /\/act_1\/adsets$/, reply: { id: 'as-new' } },
      { method: 'POST', path: /\/act_1\/adcreatives$/, reply: { id: 'cr-new' } },
      { method: 'POST', path: /\/act_1\/ads$/, reply: { id: 'ad-new' } },
    ]);
    const meta = new MetaAdapter(app, deps(fetch));
    expect(
      await meta.createCampaign('tok', 'act_1', {
        name: 'Spring',
        objective: 'sales',
        dailyBudgetMicros: 25_500_000,
      }),
    ).toEqual({ externalId: 'c-new' });
    expect(calls[1]?.body).toMatchObject({
      objective: 'OUTCOME_SALES',
      status: 'PAUSED',
      daily_budget: '2550',
    });
    await meta.createAdSet('tok', 'act_1', {
      campaignId: 'c-new',
      name: 'Gulf',
      dailyBudgetMicros: 0,
      optimizationGoal: 'leads',
      countries: ['SA', 'AE'],
      ageMin: 21,
      ageMax: 45,
    });
    const adset = calls.at(-1)?.body as Record<string, string>;
    expect(adset['status']).toBe('PAUSED');
    expect(JSON.parse(adset['targeting'] ?? '{}')).toEqual({
      geo_locations: { countries: ['SA', 'AE'] },
      age_min: 21,
      age_max: 45,
    });
    const spec = {
      adSetId: 'as-new',
      name: 'Ad',
      mediaRef: 'hash1',
      headline: 'H',
      primaryText: 'P',
      linkUrl: 'https://shop.test/',
      callToAction: 'LEARN_MORE' as const,
    };
    await expect(meta.createAd('tok', 'act_1', spec)).rejects.toMatchObject({ kind: 'invalid' });
    expect(await meta.createAd('tok', 'act_1', { ...spec, identityId: 'page-1' })).toEqual({
      externalId: 'ad-new',
    });
    expect(calls.at(-1)?.body).toMatchObject({ adset_id: 'as-new', status: 'PAUSED' });
  });

  it('uploads images as multipart and returns the image hash', async () => {
    const { fetch, calls } = stub([
      {
        method: 'POST',
        path: /\/act_1\/adimages$/,
        reply: { images: { 'a.png': { hash: 'h-123' } } },
      },
    ]);
    expect(await new MetaAdapter(app, deps(fetch)).uploadMedia('tok', 'act_1', png)).toEqual({
      mediaRef: 'h-123',
    });
    expect(calls[0]?.body).toBeInstanceOf(FormData);
  });

  it('reads lead-form submissions of lead-generation ads only', async () => {
    const { fetch, calls } = stub([
      { method: 'GET', path: /\/act_1$/, reply: { currency: 'USD' } },
      {
        method: 'GET',
        path: /\/act_1\/campaigns$/,
        reply: {
          data: [
            { id: 'lc', name: 'L', status: 'ACTIVE', objective: 'OUTCOME_LEADS' },
            { id: 'tc', name: 'T', status: 'ACTIVE', objective: 'OUTCOME_TRAFFIC' },
          ],
        },
      },
      {
        method: 'GET',
        path: /\/act_1\/adsets$/,
        reply: {
          data: [
            { id: 's1', campaign_id: 'lc', status: 'ACTIVE' },
            { id: 's2', campaign_id: 'tc', status: 'ACTIVE' },
          ],
        },
      },
      {
        method: 'GET',
        path: /\/act_1\/ads$/,
        reply: {
          data: [
            { id: 'a1', adset_id: 's1', status: 'ACTIVE' },
            { id: 'a2', adset_id: 's2', status: 'ACTIVE' },
          ],
        },
      },
      {
        method: 'GET',
        path: /\/a1\/leads$/,
        reply: {
          data: [
            {
              id: 'L1',
              created_time: '2026-12-10T10:00:00+0000',
              campaign_id: 'lc',
              form_id: 'f1',
              field_data: [
                { name: 'full_name', values: ['Sara Ali'] },
                { name: 'email', values: ['sara@example.test'] },
              ],
            },
          ],
        },
      },
    ]);
    const leads = await new MetaAdapter(app, deps(fetch)).leads(
      'tok',
      'act_1',
      new Date('2026-12-01T00:00:00Z'),
    );
    expect(leads).toEqual([
      {
        externalId: 'L1',
        createdAt: '2026-12-10T10:00:00+0000',
        campaignId: 'lc',
        adId: 'a1',
        formId: 'f1',
        fields: { full_name: 'Sara Ali', email: 'sara@example.test' },
      },
    ]);
    expect(calls.some((c) => c.url.pathname.endsWith('/a2/leads'))).toBe(false);
  });

  it('classifies Graph errors: expired token is auth, throttling is retried', async () => {
    const auth = stub([
      {
        method: 'GET',
        path: /\/me\/adaccounts$/,
        status: 400,
        reply: { error: { code: 190, message: 'expired token tok' } },
      },
    ]);
    const err = (await new MetaAdapter(app, deps(auth.fetch))
      .accounts('tok')
      .catch((e: unknown) => e)) as Error;
    expect(err).toMatchObject({ kind: 'auth', platformCode: '190' });
    expect(err.message).not.toContain('expired token');

    const throttled = stub([
      {
        method: 'GET',
        path: /\/me\/adaccounts$/,
        status: 400,
        once: true,
        reply: { error: { code: 17 } },
      },
      { method: 'GET', path: /\/me\/adaccounts$/, reply: { data: [] } },
    ]);
    await expect(new MetaAdapter(app, deps(throttled.fetch)).accounts('tok')).resolves.toEqual([]);
    expect(throttled.calls).toHaveLength(2);
  });
});

describe('TikTokAdapter (API for Business)', () => {
  const tt = { ...app, apiVersion: 'v1.3' };

  it('exchanges the auth code with the app secret in the body (never the URL)', async () => {
    const { fetch, calls } = stub([
      {
        method: 'POST',
        path: /\/oauth2\/access_token\/$/,
        reply: { code: 0, data: { access_token: 'tt-tok', scope: [1, 2] } },
      },
    ]);
    const t = await new TikTokAdapter(tt, deps(fetch)).exchangeCode({ code: 'ac' });
    expect(t.accessToken).toBe('tt-tok');
    expect(calls[0]?.url.toString()).not.toContain('shh-secret');
    expect(calls[0]?.body).toEqual({ app_id: 'app-1', secret: 'shh-secret', auth_code: 'ac' });
    await expect(new TikTokAdapter(tt).refresh()).rejects.toMatchObject({
      kind: 'not_supported',
    });
  });

  it('lists advertisers with names and currencies', async () => {
    const { fetch, calls } = stub([
      {
        method: 'GET',
        path: /\/oauth2\/advertiser\/get\/$/,
        reply: { code: 0, data: { list: [{ advertiser_id: '700' }] } },
      },
      {
        method: 'GET',
        path: /\/advertiser\/info\/$/,
        reply: {
          code: 0,
          data: { list: [{ advertiser_id: '700', name: 'Brand', currency: 'SAR' }] },
        },
      },
    ]);
    expect(await new TikTokAdapter(tt, deps(fetch)).accounts('tt-tok')).toEqual([
      { id: '700', name: 'Brand', currency: 'SAR' },
    ]);
    expect(calls[1]?.headers['Access-Token']).toBe('tt-tok');
  });

  it('pauses an ad group via adgroup/status/update', async () => {
    const { fetch, calls } = stub([
      { method: 'POST', path: /\/adgroup\/status\/update\/$/, reply: { code: 0, data: {} } },
    ]);
    await new TikTokAdapter(tt, deps(fetch)).setStatus(
      'tok',
      '700',
      { level: 'ad_set', id: 'g1' },
      'paused',
    );
    expect(calls[0]?.body).toEqual({
      advertiser_id: '700',
      adgroup_ids: ['g1'],
      operation_status: 'DISABLE',
    });
  });

  it('treats a non-zero code in an HTTP 200 body as an error', async () => {
    const { fetch } = stub([
      {
        method: 'POST',
        path: /\/campaign\/create\/$/,
        reply: { code: 40105, message: 'Access token is incorrect' },
      },
    ]);
    await expect(
      new TikTokAdapter(tt, deps(fetch)).createCampaign('tok', '700', {
        name: 'x',
        objective: 'traffic',
        dailyBudgetMicros: 50_000_000,
      }),
    ).rejects.toMatchObject({ kind: 'auth', platformCode: '40105' });
  });

  it('maps report rows and reports unsupported operations honestly', async () => {
    const { fetch } = stub([
      {
        method: 'GET',
        path: /\/report\/integrated\/get\/$/,
        reply: {
          code: 0,
          data: {
            page_info: { total_page: 1 },
            list: [
              {
                dimensions: { campaign_id: 'c7', stat_time_day: '2026-12-02 00:00:00' },
                metrics: {
                  campaign_name: 'Leads',
                  objective_type: 'LEAD_GENERATION',
                  spend: '20.5',
                  impressions: '900',
                  clicks: '30',
                  conversion: '4',
                },
              },
            ],
          },
        },
      },
    ]);
    const adapter = new TikTokAdapter(tt, deps(fetch));
    const [row] = await adapter.insights('tok', '700', { from: '2026-12-02', to: '2026-12-02' });
    expect(row).toMatchObject({
      campaignId: 'c7',
      day: '2026-12-02',
      objective: 'lead_generation',
      leads: 4,
      spendMicros: 20_500_000,
      revenueMicros: 0,
    });
    expect(adapter.capabilities.leads).toBe(true);
  });

  const regions = {
    code: 0,
    data: {
      region_info: [
        { location_id: '2921044', name: 'Germany', region_code: 'DE', level: 'COUNTRY' },
        { location_id: '290557', name: 'UAE', region_code: 'AE', level: 'COUNTRY' },
      ],
    },
  };
  const campaignOf = (objective: string) => ({
    code: 0,
    data: {
      page_info: { total_page: 1 },
      list: [{ campaign_id: 'c7', objective_type: objective }],
    },
  });
  const adSet = {
    campaignId: 'c7',
    name: 'DE leads',
    dailyBudgetMicros: 30_000_000,
    optimizationGoal: 'leads' as const,
    countries: ['DE', 'AE'],
    ageMin: 25,
    ageMax: 44,
  };

  it('creates a paused Pangle ad group with resolved location ids and age buckets', async () => {
    const { fetch, calls } = stub([
      { method: 'GET', path: /\/campaign\/get\/$/, reply: campaignOf('LEAD_GENERATION') },
      { method: 'GET', path: /\/tool\/region\/$/, reply: regions },
      {
        method: 'POST',
        path: /\/adgroup\/create\/$/,
        reply: { code: 0, data: { adgroup_id: 'ag1' } },
      },
    ]);
    const r = await new TikTokAdapter(tt, deps(fetch)).createAdSet('tok', '700', adSet);
    expect(r).toEqual({ externalId: 'ag1' });
    expect(calls[1]?.url.searchParams.get('placements')).toBe('["PLACEMENT_PANGLE"]');
    expect(calls[2]?.body).toMatchObject({
      advertiser_id: '700',
      campaign_id: 'c7',
      promotion_type: 'LEAD_GENERATION',
      promotion_target_type: 'EXTERNAL_WEBSITE',
      placement_type: 'PLACEMENT_TYPE_NORMAL',
      placements: ['PLACEMENT_PANGLE'],
      location_ids: ['2921044', '290557'],
      age_groups: ['AGE_25_34', 'AGE_35_44'],
      budget_mode: 'BUDGET_MODE_DAY',
      budget: 30,
      schedule_type: 'SCHEDULE_FROM_NOW',
      optimization_goal: 'CLICK',
      billing_event: 'CPC',
      bid_type: 'BID_TYPE_NO_BID',
      pacing: 'PACING_MODE_SMOOTH',
      operation_status: 'DISABLE',
    });
    expect((calls[2]?.body as { schedule_start_time: string }).schedule_start_time).toMatch(
      /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/,
    );
  });

  it('refuses ad group goals and countries TikTok cannot serve with image ads', async () => {
    const { fetch, calls } = stub([
      { method: 'GET', path: /\/campaign\/get\/$/, reply: campaignOf('TRAFFIC') },
      { method: 'GET', path: /\/tool\/region\/$/, reply: regions },
    ]);
    const a = new TikTokAdapter(tt, deps(fetch));
    await expect(
      a.createAdSet('tok', '700', { ...adSet, optimizationGoal: 'video_views' }),
    ).rejects.toMatchObject({ kind: 'not_supported' });
    await expect(a.createAdSet('tok', '700', adSet)).rejects.toMatchObject({
      kind: 'invalid',
      platformCode: 'OBJECTIVE_MISMATCH',
    });
    await expect(
      a.createAdSet('tok', '700', { ...adSet, optimizationGoal: 'link_clicks', countries: ['XK'] }),
    ).rejects.toMatchObject({ platformCode: 'LOCATION_UNAVAILABLE' });
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
  });

  it('creates a paused single-image ad with a custom identity', async () => {
    const { fetch, calls } = stub([
      { method: 'POST', path: /\/ad\/create\/$/, reply: { code: 0, data: { ad_ids: ['ad9'] } } },
    ]);
    const a = new TikTokAdapter(tt, deps(fetch));
    const spec = {
      adSetId: 'ag1',
      name: 'Ad',
      mediaRef: 'img-1',
      headline: 'H',
      primaryText: 'Book a free consultation',
      linkUrl: 'https://example.com/lp',
      callToAction: 'DOWNLOAD' as const,
      identityId: 'id-1',
    };
    expect(await a.createAd('tok', '700', spec)).toEqual({ externalId: 'ad9' });
    expect(calls[0]?.body).toMatchObject({
      adgroup_id: 'ag1',
      creatives: [
        {
          identity_type: 'CUSTOMIZED_USER',
          identity_id: 'id-1',
          ad_format: 'SINGLE_IMAGE',
          image_ids: ['img-1'],
          ad_text: 'Book a free consultation',
          call_to_action: 'DOWNLOAD_NOW',
          landing_page_url: 'https://example.com/lp',
          operation_status: 'DISABLE',
        },
      ],
    });
    await expect(a.createAd('tok', '700', { ...spec, identityId: '' })).rejects.toMatchObject({
      platformCode: 'IDENTITY_REQUIRED',
    });
    await expect(
      a.createAd('tok', '700', { ...spec, primaryText: 'x'.repeat(101) }),
    ).rejects.toMatchObject({ platformCode: 'AD_TEXT_LENGTH' });
  });

  it('imports Instant Form leads through a download task', async () => {
    let polls = 0;
    const csv = [
      'lead id,created_time,ad_id,ad_name,adgroup_id,adgroup_name,campaign_id,campaign_name,form_id,form_name,Name,Phone number,Email',
      '7001,2026-12-10 09:30:00(UTC+00:00),a1,Ad,g1,G,c7,C,f1,F,Sara Ali,+971500000000,sara@example.com',
      '7000,2026-11-01 09:30:00(UTC+00:00),a1,Ad,g1,G,c7,C,f1,F,Old Lead,,old@example.com',
    ].join('\n');
    const { fetch, calls } = stub([
      {
        method: 'GET',
        path: /\/page\/get\/$/,
        reply: { code: 0, data: { page_info: { total_page: 1 }, list: [{ page_id: 'p1' }] } },
      },
      {
        method: 'POST',
        path: /\/page\/lead\/task\/$/,
        reply: () =>
          polls++ === 0
            ? { code: 0, data: { task_id: 't1', status: 'CREATED' } }
            : { code: 0, data: { task_id: 't1', status: 'SUCCEED', file_type: 'csv' } },
      },
      { method: 'GET', path: /\/page\/lead\/task\/download\/$/, reply: null, text: csv },
    ]);
    const leads = await new TikTokAdapter(tt, deps(fetch)).leads(
      'tok',
      '700',
      new Date('2026-12-01T00:00:00Z'),
    );
    expect(leads).toEqual([
      {
        externalId: '7001',
        createdAt: '2026-12-10T09:30:00Z',
        campaignId: 'c7',
        adId: 'a1',
        formId: 'p1',
        fields: { full_name: 'Sara Ali', phone_number: '+971500000000', email: 'sara@example.com' },
      },
    ]);
    expect(calls[0]?.url.searchParams.get('business_type')).toBe('LEAD_GEN');
    expect(calls[2]?.body).toMatchObject({ page_id: 'p1', task_id: 't1' });
    expect(calls.at(-1)?.url.searchParams.get('task_id')).toBe('t1');
  });

  it('maps ad group report rows for audience analysis', async () => {
    const { fetch, calls } = stub([
      {
        method: 'GET',
        path: /\/report\/integrated\/get\/$/,
        reply: {
          code: 0,
          data: {
            page_info: { total_page: 1 },
            list: [
              {
                dimensions: { adgroup_id: 'g1', stat_time_day: '2026-12-02 00:00:00' },
                metrics: {
                  adgroup_name: 'DE 25-44',
                  campaign_id: 'c7',
                  campaign_name: 'Leads',
                  objective_type: 'LEAD_GENERATION',
                  spend: '10',
                  clicks: '12',
                  conversion: '2',
                },
              },
            ],
          },
        },
      },
    ]);
    const [row] = await new TikTokAdapter(tt, deps(fetch)).adSetInsights('tok', '700', {
      from: '2026-12-02',
      to: '2026-12-02',
    });
    expect(row).toMatchObject({ adSetId: 'g1', adSetName: 'DE 25-44', campaignId: 'c7', leads: 2 });
    expect(calls[0]?.url.searchParams.get('data_level')).toBe('AUCTION_ADGROUP');
  });
});

describe('SnapchatAdapter (Marketing API)', () => {
  const sc = { ...app, apiVersion: 'v1' };

  it('registers a lead webhook per free form and keeps the HMAC secret', async () => {
    const { fetch, calls } = stub([
      {
        method: 'GET',
        path: /\/adaccounts\/acc1\/lead_generation_forms$/,
        reply: {
          lead_generation_forms: [
            { lead_generation_form: { id: 'f1' } },
            { lead_generation_form: { id: 'f2' } },
          ],
        },
      },
      {
        method: 'GET',
        path: /\/lead_gen\/forms\/f1\/integrations$/,
        reply: { partnerIntegrations: [] },
      },
      {
        method: 'GET',
        path: /\/lead_gen\/forms\/f2\/integrations$/,
        reply: {
          partnerIntegrations: [
            { genericWebhookHandlerInfo: { webhookUrl: 'https://other.test' } },
          ],
        },
      },
      {
        method: 'POST',
        path: /\/lead_gen\/integrations\/public_webhook$/,
        reply: { webhookIntegrations: [{ webhookIntegration: { hmacSecret: 'hs-1' } }] },
      },
    ]);
    const r = await new SnapchatAdapter(sc, deps(fetch)).subscribeLeadWebhook(
      'tok',
      'acc1',
      'https://amos.test/api/v1/hooks/leads/t',
    );
    expect(r).toEqual({ forms: 1, secret: 'hs-1' });
    expect(calls.filter((c) => c.method === 'POST').map((c) => c.body)).toEqual([
      {
        webhook_integrations: [
          { form_id: 'f1', webhook_url: 'https://amos.test/api/v1/hooks/leads/t' },
        ],
      },
    ]);
    expect(calls[1]?.url.searchParams.get('partner_type')).toBe('PUBLIC_WEBHOOK');
  });

  it('maps a lead webhook body and refuses to pull leads', async () => {
    expect(
      parseSnapLeadWebhook({
        lead_id: 'l1',
        create_time: '1715990163718',
        campaign_id: 'c1',
        ad_id: 'a1',
        form_id: 'f1',
        first_name: 'John',
        email: 'j@example.com',
        'bad key': 'x',
      }),
    ).toEqual({
      externalId: 'l1',
      createdAt: '2024-05-17T23:56:03.718Z',
      campaignId: 'c1',
      adId: 'a1',
      formId: 'f1',
      fields: { first_name: 'John', email: 'j@example.com' },
    });
    expect(parseSnapLeadWebhook({ first_name: 'x' })).toBeNull();
    await expect(new SnapchatAdapter(sc).leads()).rejects.toMatchObject({ kind: 'not_supported' });
  });

  it('refreshes tokens with the refresh_token grant', async () => {
    const { fetch, calls } = stub([
      {
        method: 'POST',
        path: /\/login\/oauth2\/access_token$/,
        reply: { access_token: 'a2', refresh_token: 'r2', expires_in: 1800 },
      },
    ]);
    const t = await new SnapchatAdapter(sc, deps(fetch)).refresh('r1');
    expect(t).toMatchObject({ accessToken: 'a2', refreshToken: 'r2', expiresInSec: 1800 });
    expect(calls[0]?.url.host).toBe('accounts.snapchat.com');
    expect(calls[0]?.body).toMatchObject({ grant_type: 'refresh_token', refresh_token: 'r1' });
  });

  it('pauses with a read-modify-write PUT that keeps the other fields', async () => {
    const current = {
      id: 'sq1',
      campaign_id: 'cp1',
      name: 'Squad',
      status: 'ACTIVE',
      daily_budget_micro: 9_000_000,
    };
    const { fetch, calls } = stub([
      { method: 'GET', path: /\/adsquads\/sq1$/, reply: { adsquads: [{ adsquad: current }] } },
      {
        method: 'PUT',
        path: /\/campaigns\/cp1\/adsquads$/,
        reply: (c: Call) => ({
          request_status: 'SUCCESS',
          adsquads: [{ sub_request_status: 'SUCCESS', adsquad: (c.body as never)['adsquads'][0] }],
        }),
      },
    ]);
    await new SnapchatAdapter(sc, deps(fetch)).setStatus(
      'tok',
      'acc1',
      { level: 'ad_set', id: 'sq1' },
      'paused',
    );
    expect(calls[1]?.body).toEqual({ adsquads: [{ ...current, status: 'PAUSED' }] });
  });

  it('reads ad squad rows per campaign for audience analysis', async () => {
    const { fetch, calls } = stub([
      {
        method: 'GET',
        path: /\/adaccounts\/acc1$/,
        reply: { adaccounts: [{ adaccount: { timezone: 'UTC' } }] },
      },
      {
        method: 'GET',
        path: /\/adaccounts\/acc1\/campaigns$/,
        reply: { campaigns: [{ campaign: { id: 'cp1', name: 'Winter', status: 'ACTIVE' } }] },
      },
      {
        method: 'GET',
        path: /\/adaccounts\/acc1\/adsquads$/,
        reply: { adsquads: [{ adsquad: { id: 'sq1', name: 'Women 25-34' } }] },
      },
      {
        method: 'GET',
        path: /\/campaigns\/cp1\/stats$/,
        reply: {
          timeseries_stats: [
            {
              timeseries_stat: {
                breakdown_stats: {
                  adsquad: [
                    {
                      id: 'sq1',
                      timeseries: [
                        {
                          start_time: '2026-12-01T00:00:00.000Z',
                          stats: {
                            impressions: 500,
                            swipes: 9,
                            spend: 4_000_000,
                            conversion_sign_ups: 2,
                          },
                        },
                      ],
                    },
                  ],
                },
              },
            },
          ],
        },
      },
    ]);
    const rows = await new SnapchatAdapter(sc, deps(fetch)).adSetInsights('tok', 'acc1', {
      from: '2026-12-01',
      to: '2026-12-01',
    });
    expect(rows).toEqual([
      expect.objectContaining({
        campaignId: 'cp1',
        adSetId: 'sq1',
        adSetName: 'Women 25-34',
        leads: 2,
        spendMicros: 4_000_000,
        day: '2026-12-01',
      }),
    ]);
    expect(calls.at(-1)?.url.searchParams.get('breakdown')).toBe('adsquad');
  });

  it('maps stats (spend already in micro-currency) with timezone-aligned ranges', async () => {
    const { fetch, calls } = stub([
      {
        method: 'GET',
        path: /\/adaccounts\/acc1$/,
        reply: { adaccounts: [{ adaccount: { timezone: 'Asia/Riyadh' } }] },
      },
      {
        method: 'GET',
        path: /\/adaccounts\/acc1\/campaigns$/,
        reply: { campaigns: [{ campaign: { id: 'cp1', name: 'Winter' } }] },
      },
      {
        method: 'GET',
        path: /\/adaccounts\/acc1\/stats$/,
        reply: {
          timeseries_stats: [
            {
              timeseries_stat: {
                breakdown_stats: {
                  campaign: [
                    {
                      id: 'cp1',
                      timeseries: [
                        {
                          start_time: '2026-12-03T00:00:00.000+03:00',
                          stats: { impressions: 500, swipes: 25, spend: 7_250_000 },
                        },
                      ],
                    },
                  ],
                },
              },
            },
          ],
        },
      },
    ]);
    const [row] = await new SnapchatAdapter(sc, deps(fetch)).insights('tok', 'acc1', {
      from: '2026-12-03',
      to: '2026-12-03',
    });
    expect(row).toMatchObject({
      campaignId: 'cp1',
      campaignName: 'Winter',
      day: '2026-12-03',
      clicks: 25,
      spendMicros: 7_250_000,
    });
    const q = calls.at(-1)?.url.searchParams;
    expect(q?.get('start_time')).toBe('2026-12-03T00:00:00.000+03:00');
    expect(q?.get('end_time')).toBe('2026-12-04T00:00:00.000+03:00');
    expect(zoneOffset('America/New_York', '2026-07-01')).toBe('-04:00');
    expect(zoneOffset('Not/AZone', '2026-07-01')).toBe('+00:00');
  });

  it('requires a public profile before creating an ad', async () => {
    const adapter = new SnapchatAdapter(sc, deps(stub([]).fetch));
    await expect(
      adapter.createAd('tok', 'acc1', {
        adSetId: 'sq1',
        name: 'n',
        mediaRef: 'm',
        headline: 'h',
        primaryText: '',
        linkUrl: 'https://x.test/',
        callToAction: 'SHOP_NOW',
      }),
    ).rejects.toMatchObject({ kind: 'invalid' });
    await expect(adapter.leads()).rejects.toMatchObject({ kind: 'not_supported' });
  });
});

describe('GoogleAdsAdapter (REST)', () => {
  const g = {
    ...app,
    apiVersion: 'v26',
    developerToken: 'dev-tok',
    loginCustomerId: '123-456-7890',
  };

  it('uses PKCE (S256) and offline access', () => {
    const url = new URL(
      new GoogleAdsAdapter(g).authorizeUrl({
        state: 's',
        codeChallenge: 'chal',
        redirectUri: 'https://amos.test/cb',
      }),
    );
    expect(url.searchParams.get('code_challenge')).toBe('chal');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('access_type')).toBe('offline');
  });

  it('sends developer-token and login-customer-id headers and follows nextPageToken', async () => {
    const { fetch, calls } = stub([
      {
        method: 'POST',
        path: /\/customers\/1112223333\/googleAds:search$/,
        once: true,
        reply: {
          results: [{ campaign: { id: '1', name: 'A', status: 'ENABLED' } }],
          nextPageToken: 'p2',
        },
      },
      {
        method: 'POST',
        path: /\/customers\/1112223333\/googleAds:search$/,
        reply: { results: [{ campaign: { id: '2', name: 'B', status: 'PAUSED' } }] },
      },
    ]);
    const rows = await new GoogleAdsAdapter(g, deps(fetch)).search(
      'tok',
      '111-222-3333',
      'SELECT campaign.id FROM campaign',
    );
    expect(rows).toHaveLength(2);
    expect(calls[0]?.headers).toMatchObject({
      Authorization: 'Bearer tok',
      'developer-token': 'dev-tok',
      'login-customer-id': '1234567890',
    });
    expect(calls[1]?.body).toMatchObject({ pageToken: 'p2' });
  });

  it('refuses non-numeric ids and malformed dates (no GAQL injection)', async () => {
    const { fetch, calls } = stub([]);
    const adapter = new GoogleAdsAdapter(g, deps(fetch));
    await expect(
      adapter.setStatus('tok', '1112223333', { level: 'campaign', id: '1 OR 1=1' }, 'paused'),
    ).rejects.toMatchObject({ kind: 'invalid' });
    await expect(
      adapter.insights('tok', '1112223333', { from: "2026-01-01' OR '1'='1", to: '2026-01-02' }),
    ).rejects.toMatchObject({ kind: 'invalid' });
    expect(calls).toHaveLength(0);
  });

  const rsaSpec = {
    adSetId: '44',
    name: 'RSA',
    mediaRef: 'customers/1112223333/assets/9',
    headline: 'Dental implants',
    primaryText: 'Book a free consultation today.',
    linkUrl: 'https://example.com/lp',
    callToAction: 'LEARN_MORE' as const,
    extraHeadlines: ['Same-day appointments', 'Dubai Marina clinic'],
    descriptions: ['Book a free consultation today.', 'Flexible payment plans.'],
  };
  const groupType = (type: string) => ({
    method: 'POST',
    path: /\/googleAds:search$/,
    reply: { results: [{ adGroup: { type } }] },
  });
  const adCreated = {
    method: 'POST',
    path: /\/adGroupAds:mutate$/,
    reply: { results: [{ resourceName: 'customers/1112223333/adGroupAds/44~77' }] },
  };

  it('reads ad group rows for audience analysis', async () => {
    const { fetch, calls } = stub([
      {
        method: 'POST',
        path: /\/googleAds:search$/,
        reply: {
          results: [
            {
              campaign: { id: '7', name: 'Search', advertisingChannelType: 'SEARCH' },
              adGroup: { id: '44', name: 'Implants' },
              segments: { date: '2026-12-01' },
              metrics: { impressions: '100', clicks: '8', costMicros: '3000000', conversions: 2 },
            },
          ],
        },
      },
    ]);
    const [row] = await new GoogleAdsAdapter(g, deps(fetch)).adSetInsights('tok', '1112223333', {
      from: '2026-12-01',
      to: '2026-12-01',
    });
    expect(row).toMatchObject({ campaignId: '7', adSetId: '44', adSetName: 'Implants', leads: 2 });
    expect((calls[0]?.body as { query: string }).query).toContain('FROM ad_group WHERE');
  });

  it('creates a paused responsive search ad', async () => {
    const { fetch, calls } = stub([groupType('SEARCH_STANDARD'), adCreated]);
    const r = await new GoogleAdsAdapter(g, deps(fetch)).createAd('tok', '1112223333', rsaSpec);
    expect(r).toEqual({ externalId: '77' });
    expect(calls[1]?.body).toEqual({
      operations: [
        {
          create: {
            adGroup: 'customers/1112223333/adGroups/44',
            status: 'PAUSED',
            ad: {
              name: 'RSA',
              finalUrls: ['https://example.com/lp'],
              responsiveSearchAd: {
                headlines: [
                  { text: 'Dental implants' },
                  { text: 'Same-day appointments' },
                  { text: 'Dubai Marina clinic' },
                ],
                descriptions: [
                  { text: 'Book a free consultation today.' },
                  { text: 'Flexible payment plans.' },
                ],
              },
            },
          },
        },
      ],
    });
  });

  it('creates a responsive display ad with landscape and square images', async () => {
    const { fetch, calls } = stub([groupType('DISPLAY_STANDARD'), adCreated]);
    await new GoogleAdsAdapter(g, deps(fetch)).createAd('tok', '1112223333', {
      ...rsaSpec,
      longHeadline: 'Implants by specialists in Dubai Marina',
      businessName: 'Smile Clinic',
      squareMediaRef: 'customers/1112223333/assets/10',
    });
    expect(calls[1]?.body).toMatchObject({
      operations: [
        {
          create: {
            ad: {
              responsiveDisplayAd: {
                marketingImages: [{ asset: 'customers/1112223333/assets/9' }],
                squareMarketingImages: [{ asset: 'customers/1112223333/assets/10' }],
                longHeadline: { text: 'Implants by specialists in Dubai Marina' },
                businessName: 'Smile Clinic',
              },
            },
          },
        },
      ],
    });
  });

  it('refuses responsive ads that break the documented limits before sending them', async () => {
    const { fetch, calls } = stub([groupType('SEARCH_STANDARD'), groupType('DISPLAY_STANDARD')]);
    const a = new GoogleAdsAdapter(g, deps(fetch));
    await expect(
      a.createAd('tok', '1112223333', { ...rsaSpec, extraHeadlines: ['One more'] }),
    ).rejects.toMatchObject({
      kind: 'invalid',
      userMessage: 'google: a search ad needs 3-15 headlines.',
    });
    await expect(
      a.createAd('tok', '1112223333', { ...rsaSpec, headline: 'x'.repeat(31) }),
    ).rejects.toMatchObject({ platformCode: 'AD_LIMITS' });
    expect(calls.filter((c) => c.url.pathname.endsWith(':mutate'))).toHaveLength(0);
  });

  it('fails clearly without a developer token', async () => {
    const { fetch } = stub([]);
    const noDev = { ...app, apiVersion: 'v26' };
    await expect(new GoogleAdsAdapter(noDev, deps(fetch)).accounts('tok')).rejects.toMatchObject({
      kind: 'permission',
      platformCode: 'DEVELOPER_TOKEN_MISSING',
    });
  });

  it('pauses an ad group ad addressed as adGroupId~adId with an update mask', async () => {
    const { fetch, calls } = stub([
      {
        method: 'POST',
        path: /\/customers\/1112223333\/adGroupAds:mutate$/,
        reply: { results: [{ resourceName: 'customers/1112223333/adGroupAds/44~55' }] },
      },
    ]);
    await new GoogleAdsAdapter(g, deps(fetch)).setStatus(
      'tok',
      '1112223333',
      { level: 'ad', id: '44~55' },
      'paused',
    );
    expect(calls[0]?.body).toEqual({
      operations: [
        {
          update: { resourceName: 'customers/1112223333/adGroupAds/44~55', status: 'PAUSED' },
          updateMask: 'status',
        },
      ],
    });
  });

  it('creates a paused campaign with its own budget', async () => {
    const { fetch, calls } = stub([
      {
        method: 'POST',
        path: /campaignBudgets:mutate$/,
        reply: { results: [{ resourceName: 'customers/1112223333/campaignBudgets/9' }] },
      },
      {
        method: 'POST',
        path: /campaigns:mutate$/,
        reply: { results: [{ resourceName: 'customers/1112223333/campaigns/321' }] },
      },
    ]);
    const r = await new GoogleAdsAdapter(g, deps(fetch)).createCampaign('tok', '1112223333', {
      name: 'Search',
      objective: 'traffic',
      dailyBudgetMicros: 15_000_000,
    });
    expect(r).toEqual({ externalId: '321' });
    const create = (calls[1]?.body as { operations: { create: Record<string, unknown> }[] })
      .operations[0]?.create;
    expect(create).toMatchObject({
      status: 'PAUSED',
      advertisingChannelType: 'SEARCH',
      campaignBudget: 'customers/1112223333/campaignBudgets/9',
    });
  });

  it('maps lead-form submissions to CRM field names', async () => {
    const { fetch } = stub([
      {
        method: 'POST',
        path: /googleAds:search$/,
        reply: {
          results: [
            {
              leadFormSubmissionData: {
                id: 'g1',
                campaign: 'customers/1/campaigns/77',
                adGroupAd: 'customers/1/adGroupAds/5~6',
                asset: 'customers/1/assets/88',
                submissionDateTime: '2026-12-05 10:00:00+00:00',
                leadFormSubmissionFields: [
                  { fieldType: 'FULL_NAME', fieldValue: 'Omar' },
                  { fieldType: 'PHONE_NUMBER', fieldValue: '+966500000000' },
                ],
              },
            },
          ],
        },
      },
    ]);
    const [lead] = await new GoogleAdsAdapter(g, deps(fetch)).leads(
      'tok',
      '1112223333',
      new Date('2026-12-01T00:00:00Z'),
    );
    expect(lead).toEqual({
      externalId: 'g1',
      createdAt: '2026-12-05 10:00:00+00:00',
      campaignId: '77',
      adId: '5~6',
      formId: '88',
      fields: { full_name: 'Omar', phone_number: '+966500000000' },
    });
  });
});
