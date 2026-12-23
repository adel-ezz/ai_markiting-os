import type { CrmMapping, CrmProvider } from '@amos/shared';
import { AdApiError, AdHttp } from '../../integrations/http/ad-http.js';
import {
  crmClassify,
  fieldsFor,
  MAX_RECORDS_PER_SYNC,
  toRow,
  type ConnectorDeps,
  type CrmConnector,
  type CrmPull,
} from './common.js';

/**
 * Read-only CRM connectors (ADR-0033). Each one pulls records changed since a watermark and maps
 * them to lead import rows. Nothing is ever written to the CRM. Built from the providers' public
 * API documentation and verified only against stubbed responses, never a live account.
 */

const str = (v: unknown) => (typeof v === 'string' ? v : '');
const later = (a: Date | null, iso: unknown): Date | null => {
  if (typeof iso !== 'string') return a;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return a;
  return !a || d > a ? d : a;
};

// ---------------------------------------------------------------- HubSpot

export interface HubSpotCredentials {
  accessToken: string;
}

interface HubSpotPage {
  results?: { id?: string; createdAt?: string; properties?: Record<string, unknown> }[];
  paging?: { next?: { after?: string } };
}

/** HubSpot CRM search API (contacts), filtered on `lastmodifieddate`. */
export class HubSpotConnector implements CrmConnector {
  readonly provider = 'hubspot' as const;
  private readonly http: AdHttp;
  constructor(
    private readonly creds: HubSpotCredentials,
    deps: ConnectorDeps = {},
  ) {
    this.http = new AdHttp({
      platform: 'hubspot',
      hosts: ['api.hubapi.com'],
      classify: crmClassify,
      ratePerSec: 4, // search endpoints allow 5 requests per second per account
      ...(deps.fetch ? { fetch: deps.fetch } : {}),
      ...(deps.sleep ? { sleep: deps.sleep } : {}),
    });
  }

  async pull(since: Date, mapping: CrmMapping, currency: string): Promise<CrmPull> {
    const properties = fieldsFor('hubspot', mapping, ['lastmodifieddate', 'createdate']);
    const out: CrmPull = { rows: [], cursor: null, more: false };
    let after: string | undefined;
    do {
      const page = await this.http.post<HubSpotPage | null>(
        'https://api.hubapi.com/crm/objects/2026-09/contacts/search',
        {
          headers: { authorization: `Bearer ${this.creds.accessToken}` },
          json: {
            filterGroups: [
              {
                filters: [
                  {
                    propertyName: 'lastmodifieddate',
                    operator: 'GTE',
                    value: String(since.getTime()),
                  },
                ],
              },
            ],
            sorts: [{ propertyName: 'lastmodifieddate', direction: 'ASCENDING' }],
            properties,
            limit: 100,
            ...(after ? { after } : {}),
          },
          retrySafe: true, // search is a read
        },
      );
      for (const r of page?.results ?? []) {
        if (!r.id) continue;
        const fields = r.properties ?? {};
        out.rows.push(
          toRow(
            'hubspot',
            { id: r.id, createdAt: r.createdAt ?? str(fields.createdate), fields },
            mapping,
            currency,
          ),
        );
        out.cursor = later(out.cursor, fields.lastmodifieddate);
      }
      after = page?.paging?.next?.after;
      if (out.rows.length >= MAX_RECORDS_PER_SYNC) {
        out.more = !!after;
        break;
      }
    } while (after);
    return out;
  }
}

// ---------------------------------------------------------------- Zoho

export interface ZohoCredentials {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
}

const ZOHO_ACCOUNTS: Record<string, string> = {
  com: 'accounts.zoho.com',
  eu: 'accounts.zoho.eu',
  in: 'accounts.zoho.in',
  'com.au': 'accounts.zoho.com.au',
  jp: 'accounts.zoho.jp',
  'com.cn': 'accounts.zoho.com.cn',
  ca: 'accounts.zohocloud.ca',
};
const ZOHO_API: Record<string, string> = {
  com: 'www.zohoapis.com',
  eu: 'www.zohoapis.eu',
  in: 'www.zohoapis.in',
  'com.au': 'www.zohoapis.com.au',
  jp: 'www.zohoapis.jp',
  'com.cn': 'www.zohoapis.com.cn',
  ca: 'www.zohoapis.ca',
};
/** Without a page token Zoho serves at most 2,000 records (10 pages of 200). */
const ZOHO_MAX_PAGES = 10;

interface ZohoPage {
  data?: Record<string, unknown>[];
  info?: { more_records?: boolean };
}

/** Zoho CRM v8 Leads module, `If-Modified-Since` and sorted by `Modified_Time`. */
export class ZohoConnector implements CrmConnector {
  readonly provider = 'zoho' as const;
  private readonly http: AdHttp;
  private readonly accounts: string;
  private readonly api: string;
  constructor(
    dataCenter: string,
    private readonly creds: ZohoCredentials,
    deps: ConnectorDeps = {},
  ) {
    const accounts = ZOHO_ACCOUNTS[dataCenter];
    const api = ZOHO_API[dataCenter];
    if (!accounts || !api) throw new Error('Unknown Zoho data center');
    this.accounts = accounts;
    this.api = api;
    this.http = new AdHttp({
      platform: 'zoho',
      hosts: [accounts, api],
      classify: crmClassify,
      ratePerSec: 2,
      ...(deps.fetch ? { fetch: deps.fetch } : {}),
      ...(deps.sleep ? { sleep: deps.sleep } : {}),
    });
  }

  private async accessToken(): Promise<string> {
    const r = await this.http.post<{ access_token?: string; error?: string } | null>(
      `https://${this.accounts}/oauth/v2/token`,
      {
        form: {
          refresh_token: this.creds.refreshToken,
          client_id: this.creds.clientId,
          client_secret: this.creds.clientSecret,
          grant_type: 'refresh_token',
        },
      },
    );
    // Zoho answers HTTP 200 with {"error":"invalid_code"} for a revoked refresh token.
    if (!r?.access_token) throw new AdApiError('zoho', 'auth');
    return r.access_token;
  }

  async pull(since: Date, mapping: CrmMapping, currency: string): Promise<CrmPull> {
    const token = await this.accessToken();
    const fields = fieldsFor('zoho', mapping, ['Created_Time', 'Modified_Time']).slice(0, 50);
    const out: CrmPull = { rows: [], cursor: null, more: false };
    for (let page = 1; page <= ZOHO_MAX_PAGES; page++) {
      const res = await this.http.get<ZohoPage | null>(`https://${this.api}/crm/v8/Leads`, {
        headers: {
          authorization: `Zoho-oauthtoken ${token}`,
          'if-modified-since': since.toISOString().replace(/\.\d{3}Z$/, '+00:00'),
        },
        query: {
          fields: fields.join(','),
          per_page: 200,
          page,
          sort_by: 'Modified_Time',
          sort_order: 'asc',
        },
      });
      // 204 / 304: nothing changed since the watermark.
      for (const r of res?.data ?? []) {
        if (typeof r.id !== 'string' && typeof r.id !== 'number') continue;
        out.rows.push(
          toRow(
            'zoho',
            { id: String(r.id), createdAt: str(r.Created_Time), fields: r },
            mapping,
            currency,
          ),
        );
        out.cursor = later(out.cursor, r.Modified_Time);
      }
      if (!res?.info?.more_records) return out;
      if (page === ZOHO_MAX_PAGES) out.more = true;
    }
    return out;
  }
}

// ---------------------------------------------------------------- Salesforce

export interface SalesforceCredentials {
  clientId: string;
  clientSecret: string;
}
export const SALESFORCE_API_VERSION = 'v65.0';

interface SoqlPage {
  records?: Record<string, unknown>[];
  done?: boolean;
  nextRecordsUrl?: string;
}

/**
 * Salesforce REST query (SOQL) on the Lead object, authenticated with the OAuth client
 * credentials flow of an external client app. The token request is UNVERIFIED against the
 * official help pages (not reachable from the build environment): confirm it at activation.
 */
export class SalesforceConnector implements CrmConnector {
  readonly provider = 'salesforce' as const;
  private readonly http: AdHttp;
  private readonly base: string;
  constructor(
    instanceUrl: string,
    private readonly creds: SalesforceCredentials,
    deps: ConnectorDeps & { apiVersion?: string } = {},
    private readonly apiVersion = deps.apiVersion ?? SALESFORCE_API_VERSION,
  ) {
    const u = new URL(instanceUrl);
    this.base = `https://${u.hostname}`;
    this.http = new AdHttp({
      platform: 'salesforce',
      hosts: [u.hostname],
      classify: crmClassify,
      ratePerSec: 5,
      ...(deps.fetch ? { fetch: deps.fetch } : {}),
      ...(deps.sleep ? { sleep: deps.sleep } : {}),
    });
  }

  private async accessToken(): Promise<string> {
    const r = await this.http.post<{ access_token?: string } | null>(
      `${this.base}/services/oauth2/token`,
      {
        form: {
          grant_type: 'client_credentials',
          client_id: this.creds.clientId,
          client_secret: this.creds.clientSecret,
        },
      },
    );
    if (!r?.access_token) throw new AdApiError('salesforce', 'auth');
    return r.access_token;
  }

  async pull(since: Date, mapping: CrmMapping, currency: string): Promise<CrmPull> {
    const token = await this.accessToken();
    // Field names are validated as API names by crmMappingSchema; the date is generated here.
    const fields = fieldsFor('salesforce', mapping, ['Id', 'CreatedDate', 'LastModifiedDate']);
    const ts = since.toISOString().replace(/\.\d{3}Z$/, 'Z');
    const q = `SELECT ${fields.join(', ')} FROM Lead WHERE LastModifiedDate >= ${ts} ORDER BY LastModifiedDate ASC LIMIT ${String(MAX_RECORDS_PER_SYNC)}`;
    const headers = { authorization: `Bearer ${token}` };
    const out: CrmPull = { rows: [], cursor: null, more: false };
    let page = await this.http.get<SoqlPage>(
      `${this.base}/services/data/${this.apiVersion}/query`,
      { headers, query: { q } },
    );
    for (;;) {
      for (const r of page.records ?? []) {
        if (typeof r.Id !== 'string') continue;
        out.rows.push(
          toRow(
            'salesforce',
            { id: r.Id, createdAt: str(r.CreatedDate), fields: r },
            mapping,
            currency,
          ),
        );
        out.cursor = later(out.cursor, r.LastModifiedDate);
      }
      const next = page.nextRecordsUrl;
      if (page.done !== false || !next) break;
      if (!next.startsWith('/services/data/')) break; // never follow anything else
      page = await this.http.get<SoqlPage>(`${this.base}${next}`, { headers });
    }
    out.more = out.rows.length >= MAX_RECORDS_PER_SYNC;
    return out;
  }
}

export type CrmCredentials =
  | ({ provider: 'hubspot' } & HubSpotCredentials)
  | ({ provider: 'zoho' } & ZohoCredentials)
  | ({ provider: 'salesforce' } & SalesforceCredentials);

/** Builds the connector for a stored connection. */
export function buildConnector(
  provider: CrmProvider,
  settings: Record<string, string>,
  creds: CrmCredentials,
  deps: ConnectorDeps = {},
): CrmConnector {
  switch (creds.provider) {
    case 'hubspot':
      return new HubSpotConnector(creds, deps);
    case 'zoho':
      return new ZohoConnector(settings.dataCenter ?? 'com', creds, deps);
    case 'salesforce':
      if (provider !== 'salesforce' || !settings.instanceUrl) throw new Error('instance URL');
      return new SalesforceConnector(settings.instanceUrl, creds, deps);
  }
}
