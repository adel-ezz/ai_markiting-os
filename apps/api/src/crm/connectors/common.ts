import {
  AD_PLATFORMS,
  stageToLead,
  type AdPlatform,
  type CrmMapping,
  type CrmProvider,
  type LeadContact,
  type LeadImportRow,
  type LeadStage,
} from '@amos/shared';
import type { ErrorClassifier, FetchLike } from '../../integrations/http/ad-http.js';

/** Records changed since a watermark, mapped to import rows. */
export interface CrmPull {
  rows: LeadImportRow[];
  /** Highest modification time seen; the next sync starts there (inclusive, imports are idempotent). */
  cursor: Date | null;
  /** True when the per-sync cap was reached and more records are waiting. */
  more: boolean;
}

export interface CrmConnector {
  readonly provider: CrmProvider;
  pull(since: Date, mapping: CrmMapping, currency: string): Promise<CrmPull>;
}

export interface ConnectorDeps {
  fetch?: FetchLike;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

/** At most this many records per sync; the cursor carries the rest to the next run. */
export const MAX_RECORDS_PER_SYNC = 5000;

/** Built-in field names and status mapping per provider (the company's mapping overrides). */
export interface ProviderDefaults {
  statusField: string;
  statusMap: Record<string, LeadStage>;
  first: string;
  last: string;
  full?: string;
  email: string;
  phone: string[];
  company: string;
}

export const DEFAULTS: Record<CrmProvider, ProviderDefaults> = {
  // HubSpot contact lifecycle stages (internal values).
  hubspot: {
    statusField: 'lifecyclestage',
    statusMap: {
      lead: 'new',
      marketingqualifiedlead: 'contacted',
      salesqualifiedlead: 'qualified',
      opportunity: 'qualified',
      customer: 'won',
    },
    first: 'firstname',
    last: 'lastname',
    email: 'email',
    phone: ['phone', 'mobilephone'],
    company: 'company',
  },
  // Zoho CRM standard Lead_Status picklist values.
  zoho: {
    statusField: 'Lead_Status',
    statusMap: {
      'not contacted': 'new',
      'attempted to contact': 'contacted',
      'contact in future': 'contacted',
      contacted: 'contacted',
      'pre-qualified': 'qualified',
      'not qualified': 'unqualified',
      'junk lead': 'unqualified',
      'lost lead': 'lost',
    },
    first: 'First_Name',
    last: 'Last_Name',
    full: 'Full_Name',
    email: 'Email',
    phone: ['Phone', 'Mobile'],
    company: 'Company',
  },
  // Salesforce standard Lead Status values.
  salesforce: {
    statusField: 'Status',
    statusMap: {
      'open - not contacted': 'new',
      'working - contacted': 'contacted',
      'closed - converted': 'won',
      'closed - not converted': 'lost',
    },
    first: 'FirstName',
    last: 'LastName',
    email: 'Email',
    phone: ['Phone', 'MobilePhone'],
    company: 'Company',
  },
};

/** Every field a sync must request for this mapping (deduplicated). */
export function fieldsFor(provider: CrmProvider, m: CrmMapping, extra: string[]): string[] {
  const d = DEFAULTS[provider];
  return [
    ...new Set(
      [
        ...extra,
        d.first,
        d.last,
        d.full,
        d.email,
        ...d.phone,
        d.company,
        m.statusField ?? d.statusField,
        m.campaignField,
        m.platformField,
        m.valueField,
        m.bookedField,
        m.attendedField,
      ].filter((f): f is string => !!f),
    ),
  ];
}

const text = (v: unknown): string =>
  typeof v === 'string'
    ? v.trim()
    : typeof v === 'number' || typeof v === 'boolean'
      ? String(v)
      : '';

function flag(v: unknown): boolean | undefined {
  const s = text(v).toLowerCase();
  if (!s) return undefined;
  if (['false', 'no', '0', 'n'].includes(s)) return false;
  return true; // true / yes / a date or datetime value
}

export function platformOf(v: unknown): AdPlatform | undefined {
  const s = text(v).toLowerCase();
  if (!s) return undefined;
  if ((AD_PLATFORMS as readonly string[]).includes(s)) return s as AdPlatform;
  if (/facebook|instagram|\bmeta\b|\bfb\b|\big\b/.test(s)) return 'meta';
  if (s.includes('tiktok')) return 'tiktok';
  if (s.includes('snap')) return 'snapchat';
  if (/google|adwords|youtube/.test(s)) return 'google';
  return undefined;
}

/** One CRM record → an import row, using the defaults and the company's mapping. */
export function toRow(
  provider: CrmProvider,
  rec: { id: string; createdAt: string; fields: Record<string, unknown> },
  m: CrmMapping,
  currency: string,
): LeadImportRow {
  const d = DEFAULTS[provider];
  const f = rec.fields;
  const name =
    [text(f[d.first]), text(f[d.last])].filter(Boolean).join(' ') ||
    (d.full ? text(f[d.full]) : '');
  const contact: LeadContact = {
    ...(name ? { name: name.slice(0, 200) } : {}),
    ...(text(f[d.email]) ? { email: text(f[d.email]) } : {}),
    ...(d.phone.map((k) => text(f[k])).find(Boolean)
      ? { phone: d.phone.map((k) => text(f[k])).find(Boolean) ?? '' }
      : {}),
    ...(text(f[d.company]) ? { company: text(f[d.company]).slice(0, 200) } : {}),
  };
  const map: Record<string, LeadStage> = {};
  for (const [k, v] of Object.entries({ ...d.statusMap, ...m.statusMap })) map[k.toLowerCase()] = v;
  const stage = map[text(f[m.statusField ?? d.statusField]).toLowerCase()];
  const st = stage ? stageToLead(stage) : {};
  const booked = m.bookedField ? flag(f[m.bookedField]) : undefined;
  const attended = m.attendedField ? flag(f[m.attendedField]) : undefined;
  const value = m.valueField ? Number(text(f[m.valueField]).replace(/[^0-9.]/g, '')) : NaN;
  const campaign = m.campaignField ? text(f[m.campaignField]).slice(0, 120) : '';
  const platform = m.platformField ? platformOf(f[m.platformField]) : undefined;
  const day = /^\d{4}-\d{2}-\d{2}/.exec(rec.createdAt)?.[0];
  return {
    externalId: rec.id,
    statusProvided: st.status !== undefined,
    lead: {
      contact,
      status: st.status ?? 'new',
      currency,
      ...(platform ? { platform } : {}),
      ...(campaign ? { externalCampaignId: campaign } : {}),
      ...(Number.isFinite(value) && value >= 0 && value <= 1e9 ? { value } : {}),
      ...(day ? { leadDate: day } : {}),
      // An explicit field wins over a stage implied by the status.
      ...((booked ?? st.booked) !== undefined ? { booked: booked ?? st.booked } : {}),
      ...((attended ?? st.attended) !== undefined ? { attended: attended ?? st.attended } : {}),
    },
  };
}

/** Status-code based classifier shared by the CRM connectors (bodies are never surfaced). */
export const crmClassify: ErrorClassifier = (status) => {
  if (status === 401) return { kind: 'auth' };
  if (status === 403) return { kind: 'permission' };
  if (status === 429) return { kind: 'rate_limit' };
  if (status >= 500) return { kind: 'transient' };
  if (status >= 400) return { kind: 'invalid', code: String(status) };
  return null;
};
