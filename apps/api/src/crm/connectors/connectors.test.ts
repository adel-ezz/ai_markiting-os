import { describe, expect, it } from 'vitest';
import type { CrmMapping } from '@amos/shared';
import { AdApiError, type FetchLike } from '../../integrations/http/ad-http.js';
import { platformOf, toRow } from './common.js';
import { HubSpotConnector, SalesforceConnector, ZohoConnector } from './connectors.js';

interface Call {
  method: string;
  url: URL;
  headers: Record<string, string>;
  body: string;
}
/** Stub CRM API: answers by "METHOD host+path"; records every call. No network. */
function stub(routes: Record<string, (c: Call, n: number) => { status?: number; body?: unknown }>) {
  const calls: Call[] = [];
  const counts = new Map<string, number>();
  const fetch: FetchLike = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input.toString());
    const call: Call = {
      method: init?.method ?? 'GET',
      url,
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: typeof init?.body === 'string' ? init.body : '',
    };
    calls.push(call);
    const key = `${call.method} ${url.host}${url.pathname}`;
    const route = routes[key];
    const n = (counts.get(key) ?? 0) + 1;
    counts.set(key, n);
    if (!route) return Promise.resolve(new Response('{}', { status: 404 }));
    const r = route(call, n);
    const status = r.status ?? 200;
    const text = r.body === undefined ? '' : JSON.stringify(r.body);
    return Promise.resolve(
      new Response(status === 204 || status === 304 ? null : text, { status }),
    );
  };
  return { fetch, calls };
}
const deps = (fetch: FetchLike) => ({ fetch, sleep: () => Promise.resolve() });
const mapping: CrmMapping = { statusMap: {} };
const since = new Date('2026-01-01T00:00:00.000Z');

describe('HubSpotConnector', () => {
  it('searches contacts modified since the watermark, follows paging and maps stages', async () => {
    const s = stub({
      'POST api.hubapi.com/crm/objects/2026-09/contacts/search': (_c, n) =>
        n === 1
          ? {
              body: {
                results: [
                  {
                    id: '101',
                    createdAt: '2026-01-02T10:00:00Z',
                    properties: {
                      firstname: 'Sara',
                      lastname: 'Ali',
                      email: 'sara@example.com',
                      lifecyclestage: 'customer',
                      lastmodifieddate: '2026-01-03T00:00:00Z',
                      utm_campaign: 'cmp-1',
                      source: 'Facebook Ads',
                      amount: '1,250.50',
                      demo_booked: 'true',
                    },
                  },
                ],
                paging: { next: { after: '1' } },
              },
            }
          : {
              body: {
                results: [
                  {
                    id: '102',
                    createdAt: '2026-01-04T10:00:00Z',
                    properties: {
                      email: 'o@example.com',
                      lastmodifieddate: '2026-01-05T00:00:00Z',
                    },
                  },
                ],
              },
            },
    });
    const c = new HubSpotConnector({ accessToken: 'pat-test-token' }, deps(s.fetch));
    const out = await c.pull(
      since,
      {
        statusMap: {},
        campaignField: 'utm_campaign',
        platformField: 'source',
        valueField: 'amount',
        bookedField: 'demo_booked',
      },
      'AED',
    );
    expect(s.calls).toHaveLength(2);
    const first = JSON.parse(s.calls[0]?.body ?? '{}') as {
      filterGroups: { filters: { propertyName: string; operator: string; value: string }[] }[];
      properties: string[];
      after?: string;
    };
    expect(first.filterGroups[0]?.filters[0]).toEqual({
      propertyName: 'lastmodifieddate',
      operator: 'GTE',
      value: String(since.getTime()),
    });
    expect(first.properties).toEqual(expect.arrayContaining(['utm_campaign', 'demo_booked']));
    expect(JSON.parse(s.calls[1]?.body ?? '{}')).toMatchObject({ after: '1' });
    expect(s.calls[0]?.headers.authorization).toBe('Bearer pat-test-token');
    expect(out.rows).toHaveLength(2);
    expect(out.rows[0]).toMatchObject({
      externalId: '101',
      statusProvided: true,
      lead: {
        status: 'won',
        platform: 'meta',
        externalCampaignId: 'cmp-1',
        value: 1250.5,
        booked: true,
        leadDate: '2026-01-02',
        currency: 'AED',
        contact: { name: 'Sara Ali', email: 'sara@example.com' },
      },
    });
    expect(out.rows[1]?.statusProvided).toBe(false);
    expect(out.cursor?.toISOString()).toBe('2026-01-05T00:00:00.000Z');
    expect(out.more).toBe(false);
  });

  it('surfaces a rejected token as an auth error without retrying', async () => {
    const s = stub({
      'POST api.hubapi.com/crm/objects/2026-09/contacts/search': () => ({ status: 401 }),
    });
    const c = new HubSpotConnector({ accessToken: 'pat-test-token' }, deps(s.fetch));
    await expect(c.pull(since, mapping, 'USD')).rejects.toMatchObject({ kind: 'auth' });
    expect(s.calls).toHaveLength(1);
  });
});

describe('ZohoConnector', () => {
  const token = {
    'POST accounts.zoho.eu/oauth/v2/token': () => ({
      body: {
        access_token: 'zoho-access',
        expires_in: 3600,
        api_domain: 'https://www.zohoapis.eu',
      },
    }),
  };

  it('refreshes the token on the data-center host and pages Leads by Modified_Time', async () => {
    const s = stub({
      ...token,
      'GET www.zohoapis.eu/crm/v8/Leads': (_c, n) => ({
        body: {
          data: [
            {
              id: n === 1 ? '9001' : '9002',
              First_Name: 'Omar',
              Last_Name: 'H',
              Email: 'omar@example.com',
              Lead_Status: n === 1 ? 'Junk Lead' : 'Contacted',
              Created_Time: '2026-01-02T10:00:00+04:00',
              Modified_Time: n === 1 ? '2026-01-03T10:00:00+04:00' : '2026-01-04T10:00:00+04:00',
            },
          ],
          info: { more_records: n === 1 },
        },
      }),
    });
    const c = new ZohoConnector(
      'eu',
      { clientId: 'cid-1', clientSecret: 'secret-1', refreshToken: 'refresh-token-1' },
      deps(s.fetch),
    );
    const out = await c.pull(since, mapping, 'EUR');
    const refresh = s.calls[0];
    expect(refresh?.url.host).toBe('accounts.zoho.eu');
    expect(new URLSearchParams(refresh?.body)).toEqual(
      new URLSearchParams({
        refresh_token: 'refresh-token-1',
        client_id: 'cid-1',
        client_secret: 'secret-1',
        grant_type: 'refresh_token',
      }),
    );
    const get = s.calls[1];
    expect(get?.headers.authorization).toBe('Zoho-oauthtoken zoho-access');
    expect(get?.headers['if-modified-since']).toBe('2026-01-01T00:00:00+00:00');
    expect(get?.url.searchParams.get('sort_by')).toBe('Modified_Time');
    expect(get?.url.searchParams.get('fields')?.split(',')).toEqual(
      expect.arrayContaining(['Lead_Status', 'Email', 'Modified_Time']),
    );
    expect(s.calls[2]?.url.searchParams.get('page')).toBe('2');
    expect(out.rows.map((r) => r.lead.status)).toEqual(['unqualified', 'contacted']);
    expect(out.cursor?.toISOString()).toBe('2026-01-04T06:00:00.000Z');
  });

  it('treats 304 Not Modified as no changes', async () => {
    const s = stub({ ...token, 'GET www.zohoapis.eu/crm/v8/Leads': () => ({ status: 304 }) });
    const c = new ZohoConnector(
      'eu',
      { clientId: 'cid-1', clientSecret: 'secret-1', refreshToken: 'refresh-token-1' },
      deps(s.fetch),
    );
    expect(await c.pull(since, mapping, 'EUR')).toEqual({ rows: [], cursor: null, more: false });
  });

  it('reports a revoked refresh token (HTTP 200 with an error body) as auth', async () => {
    const s = stub({
      'POST accounts.zoho.eu/oauth/v2/token': () => ({ body: { error: 'invalid_code' } }),
    });
    const c = new ZohoConnector(
      'eu',
      { clientId: 'cid-1', clientSecret: 'secret-1', refreshToken: 'refresh-token-1' },
      deps(s.fetch),
    );
    await expect(c.pull(since, mapping, 'EUR')).rejects.toMatchObject({ kind: 'auth' });
  });
});

describe('SalesforceConnector', () => {
  const host = 'acme.my.salesforce.com';
  it('uses client credentials, a bounded SOQL query and follows nextRecordsUrl', async () => {
    const s = stub({
      [`POST ${host}/services/oauth2/token`]: () => ({ body: { access_token: 'sf-token' } }),
      [`GET ${host}/services/data/v65.0/query`]: () => ({
        body: {
          done: false,
          nextRecordsUrl: '/services/data/v65.0/query/01g-2000',
          records: [
            {
              Id: '00Q1',
              FirstName: 'Lina',
              LastName: 'K',
              Email: 'lina@example.com',
              Status: 'Closed - Converted',
              CreatedDate: '2026-01-02T10:00:00.000+0000',
              LastModifiedDate: '2026-01-03T10:00:00.000+0000',
            },
          ],
        },
      }),
      [`GET ${host}/services/data/v65.0/query/01g-2000`]: () => ({
        body: {
          done: true,
          records: [
            {
              Id: '00Q2',
              Status: 'Working - Contacted',
              CreatedDate: '2026-01-02T11:00:00.000+0000',
              LastModifiedDate: '2026-01-04T10:00:00.000+0000',
            },
          ],
        },
      }),
    });
    const c = new SalesforceConnector(
      `https://${host}`,
      { clientId: 'sf-client', clientSecret: 'sf-secret' },
      deps(s.fetch),
    );
    const out = await c.pull(since, { statusMap: {}, valueField: 'Deal_Value__c' }, 'USD');
    expect(new URLSearchParams(s.calls[0]?.body).get('grant_type')).toBe('client_credentials');
    const q = s.calls[1]?.url.searchParams.get('q') ?? '';
    expect(q).toContain('FROM Lead WHERE LastModifiedDate >= 2026-01-01T00:00:00Z');
    expect(q).toContain('Deal_Value__c');
    expect(q).toMatch(/ORDER BY LastModifiedDate ASC LIMIT 5000$/);
    expect(s.calls[2]?.headers.authorization).toBe('Bearer sf-token');
    expect(out.rows.map((r) => [r.externalId, r.lead.status])).toEqual([
      ['00Q1', 'won'],
      ['00Q2', 'contacted'],
    ]);
    expect(out.cursor?.toISOString()).toBe('2026-01-04T10:00:00.000Z');
  });

  it('never follows a pagination link off the Salesforce data API', async () => {
    const s = stub({
      [`POST ${host}/services/oauth2/token`]: () => ({ body: { access_token: 'sf-token' } }),
      [`GET ${host}/services/data/v65.0/query`]: () => ({
        body: { done: false, nextRecordsUrl: '//evil.example.com/x', records: [] },
      }),
    });
    const c = new SalesforceConnector(
      `https://${host}`,
      { clientId: 'sf-client', clientSecret: 'sf-secret' },
      deps(s.fetch),
    );
    await c.pull(since, mapping, 'USD');
    expect(s.calls.every((x) => x.url.host === host)).toBe(true);
    expect(s.calls).toHaveLength(2);
  });
});

describe('mapping helpers', () => {
  it('matches ad platforms loosely', () => {
    expect(platformOf('Instagram')).toBe('meta');
    expect(platformOf('TikTok Ads')).toBe('tiktok');
    expect(platformOf('snapchat')).toBe('snapchat');
    expect(platformOf('Google / CPC')).toBe('google');
    expect(platformOf('Referral')).toBeUndefined();
  });

  it('applies the company status map over the provider defaults, case-insensitively', () => {
    const row = toRow(
      'salesforce',
      {
        id: '1',
        createdAt: '2026-01-01T00:00:00Z',
        fields: { Status: 'Appointment Set', Showed__c: 'false' },
      },
      { statusMap: { 'appointment set': 'booked' }, attendedField: 'Showed__c' },
      'USD',
    );
    expect(row).toMatchObject({
      statusProvided: false,
      lead: { booked: true, attended: false, status: 'new' },
    });
  });

  it('rejects the AdApiError type for unknown data centers at construction', () => {
    expect(
      () => new ZohoConnector('xx', { clientId: 'a', clientSecret: 'b', refreshToken: 'c' }),
    ).toThrow();
    expect(new AdApiError('zoho', 'auth').kind).toBe('auth');
  });
});
