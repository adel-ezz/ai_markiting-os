import { z } from 'zod';
import { AD_PLATFORMS, type AdPlatform } from './ads.js';
import { toMicros } from './campaigns.js';

/** CRM, lead quality and sales contracts (Phase 10, ADR-0020). */
export const LEAD_STATUSES = [
  'new',
  'contacted',
  'qualified',
  'unqualified',
  'won',
  'lost',
] as const;
export type LeadStatus = (typeof LEAD_STATUSES)[number];
/** Statuses that prove the lead reached sales-qualified at some point. */
export const QUALIFIED_STATUSES: readonly LeadStatus[] = ['qualified', 'won'];
export const LEAD_SOURCES = ['manual', 'import', 'crm', 'ads'] as const;
export type LeadSource = (typeof LEAD_SOURCES)[number];

const currency = z
  .string()
  .regex(/^[A-Z]{3}$/, 'ISO 4217 code')
  .default('USD');
const day = z.iso.date();
const optText = (max: number) => z.string().trim().max(max).optional();

/** Contact details are personal data: stored encrypted, masked for roles without crm:manage. */
export const leadContactSchema = z.strictObject({
  name: optText(200),
  email: z.email().max(254).optional(),
  phone: z
    .string()
    .trim()
    .regex(/^\+?[0-9 ()-]{5,25}$/, 'phone number')
    .optional(),
  company: optText(200),
});
export type LeadContact = z.infer<typeof leadContactSchema>;

export const leadCreateSchema = z.strictObject({
  contact: leadContactSchema,
  status: z.enum(LEAD_STATUSES).default('new'),
  platform: z.enum(AD_PLATFORMS).optional(),
  externalCampaignId: optText(120),
  value: z.number().min(0).max(1e9).optional(),
  currency,
  leadDate: day.optional(),
  notes: optText(2000),
  /** Appointment booked / attended (Phase 20 funnel stages). Omitted keeps the stored state. */
  booked: z.boolean().optional(),
  attended: z.boolean().optional(),
});
export type LeadCreate = z.infer<typeof leadCreateSchema>;

export const leadUpdateSchema = z.strictObject({
  version: z.number().int().min(1),
  status: z.enum(LEAD_STATUSES).optional(),
  value: z.number().min(0).max(1e9).optional(),
  notes: optText(2000),
  booked: z.boolean().optional(),
  attended: z.boolean().optional(),
});
export type LeadUpdate = z.infer<typeof leadUpdateSchema>;

export const leadListQuerySchema = z.strictObject({
  status: z.enum(LEAD_STATUSES).optional(),
  source: z.enum(LEAD_SOURCES).optional(),
  from: day.optional(),
  to: day.optional(),
});
export type LeadListQuery = z.infer<typeof leadListQuerySchema>;

export interface ScoreReason {
  code: string;
  points: number;
}
export interface LeadView {
  id: string;
  source: LeadSource;
  mock: boolean;
  status: LeadStatus;
  platform: string | null;
  externalCampaignId: string | null;
  campaignName: string | null;
  /** Full contact for crm:manage; masked (j***@example.com) otherwise; null once anonymised. */
  contact: LeadContact | null;
  masked: boolean;
  anonymized: boolean;
  score: number;
  scoreReasons: ScoreReason[];
  valueMicros: number;
  currency: string;
  leadDate: string;
  qualifiedAt: string | null;
  bookedAt: string | null;
  attendedAt: string | null;
  wonAt: string | null;
  notes: string;
  version: number;
  createdAt: string;
}

const FREE_MAIL = new Set([
  'gmail.com',
  'googlemail.com',
  'yahoo.com',
  'hotmail.com',
  'outlook.com',
  'live.com',
  'icloud.com',
  'aol.com',
  'proton.me',
  'protonmail.com',
  'mail.ru',
  'yandex.com',
  'gmx.com',
]);

/**
 * Explainable rule-based lead score (0–100). Every point is traceable to a reason code, so sales
 * can see *why* a lead ranks high. Deliberately simple and deterministic; no AI, no hidden weights.
 */
export function scoreLead(input: {
  contact: LeadContact | null;
  status: LeadStatus;
  attributed: boolean;
  value: number;
}): { score: number; reasons: ScoreReason[] } {
  const reasons: ScoreReason[] = [];
  const c = input.contact;
  if (c?.email) {
    const domain = c.email.split('@')[1]?.toLowerCase() ?? '';
    reasons.push(
      FREE_MAIL.has(domain)
        ? { code: 'personal_email', points: 5 }
        : { code: 'business_email', points: 20 },
    );
  }
  if (c?.phone) reasons.push({ code: 'phone', points: 15 });
  if (c?.company) reasons.push({ code: 'company', points: 10 });
  if (c?.name) reasons.push({ code: 'name', points: 5 });
  if (input.attributed) reasons.push({ code: 'campaign_attributed', points: 10 });
  if (input.value > 0) reasons.push({ code: 'deal_value', points: 10 });
  const statusPoints: Record<LeadStatus, number> = {
    new: 0,
    contacted: 10,
    qualified: 30,
    won: 40,
    unqualified: -40,
    lost: -10,
  };
  if (statusPoints[input.status] !== 0)
    reasons.push({ code: `status_${input.status}`, points: statusPoints[input.status] });
  const total = reasons.reduce((s, r) => s + r.points, 0);
  return { score: Math.max(0, Math.min(100, total)), reasons };
}

/** Masks contact data for readers without crm:manage (least privilege for personal data). */
export function maskContact(c: LeadContact): LeadContact {
  const m: LeadContact = {};
  if (c.name) m.name = `${c.name.slice(0, 1)}***`;
  if (c.email) {
    const [user = '', domain = ''] = c.email.split('@');
    m.email = `${user.slice(0, 1)}***@${domain}`;
  }
  if (c.phone) m.phone = `***${c.phone.replace(/\D/g, '').slice(-2)}`;
  if (c.company) m.company = c.company;
  return m;
}

/** RFC 4180 CSV parser (quoted fields, escaped quotes, CRLF/LF). Returns rows of raw cells. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  const src = text.startsWith('﻿') ? text.slice(1) : text;
  for (let i = 0; i < src.length; i++) {
    const ch = src.charAt(i);
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else cell += ch;
    } else if (ch === '"' && cell === '') quoted = true;
    else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(cell);
      cell = '';
      if (row.some((v) => v !== '')) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((v) => v !== '')) rows.push(row);
  return rows;
}

export const LEAD_IMPORT_COLUMNS = [
  'external_id',
  'name',
  'email',
  'phone',
  'company',
  'status',
  'value',
  'currency',
  'platform',
  'campaign_id',
  'lead_date',
  'booked',
  'attended',
] as const;
export const LEAD_IMPORT_MAX_ROWS = 5000;
export const leadImportSchema = z.strictObject({
  csv: z.string().min(1).max(2_000_000),
});

/** Base64 .xlsx workbook (the JSON body limit keeps it under about 700 KB). */
export const leadImportXlsxSchema = z.strictObject({
  xlsx: z
    .string()
    .min(4)
    .max(1_000_000)
    .regex(/^[A-Za-z0-9+/]+={0,2}$/, 'base64'),
});

export interface LeadImportRow {
  externalId?: string;
  /** False when the file has no status for this row: updates then keep the stored status. */
  statusProvided: boolean;
  lead: LeadCreate;
}
export interface LeadImportResult {
  created: number;
  updated: number;
  errors: { line: number; message: string }[];
}

/** Maps a parsed CSV (header row required) to validated leads; invalid rows are reported, not dropped silently. */
export function mapLeadCsv(rows: string[][]): {
  ok: { line: number; row: LeadImportRow }[];
  errors: { line: number; message: string }[];
} {
  const [header, ...body] = rows;
  const errors: { line: number; message: string }[] = [];
  const ok: { line: number; row: LeadImportRow }[] = [];
  if (!header) return { ok, errors: [{ line: 1, message: 'The file is empty.' }] };
  const cols = header.map((h) => h.trim().toLowerCase());
  const unknown = cols.filter((c) => !(LEAD_IMPORT_COLUMNS as readonly string[]).includes(c));
  if (unknown.length)
    return { ok, errors: [{ line: 1, message: `Unknown columns: ${unknown.join(', ')}` }] };
  if (body.length > LEAD_IMPORT_MAX_ROWS)
    return {
      ok,
      errors: [{ line: 1, message: `At most ${LEAD_IMPORT_MAX_ROWS} rows per import.` }],
    };
  body.forEach((cells, idx) => {
    const line = idx + 2;
    const get = (k: string) => {
      const i = cols.indexOf(k);
      const v = i < 0 ? '' : (cells[i] ?? '').trim();
      return v === '' ? undefined : v;
    };
    const value = get('value');
    const flag = (k: string) => {
      const v = get(k)?.toLowerCase();
      if (v === undefined) return {};
      if (['yes', 'true', '1', 'y', 'نعم'].includes(v)) return { [k]: true };
      if (['no', 'false', '0', 'n', 'لا'].includes(v)) return { [k]: false };
      return { [k]: v };
    };
    const parsed = leadCreateSchema.safeParse({
      ...flag('booked'),
      ...flag('attended'),
      contact: {
        ...(get('name') ? { name: get('name') } : {}),
        ...(get('email') ? { email: get('email') } : {}),
        ...(get('phone') ? { phone: get('phone') } : {}),
        ...(get('company') ? { company: get('company') } : {}),
      },
      ...(get('status') ? { status: get('status')?.toLowerCase() } : {}),
      ...(get('platform') ? { platform: get('platform')?.toLowerCase() } : {}),
      ...(get('campaign_id') ? { externalCampaignId: get('campaign_id') } : {}),
      ...(value !== undefined ? { value: Number(value) } : {}),
      ...(get('currency') ? { currency: get('currency')?.toUpperCase() } : {}),
      ...(get('lead_date') ? { leadDate: get('lead_date') } : {}),
    });
    const externalId = get('external_id');
    if (externalId && externalId.length > 120)
      errors.push({ line, message: 'external_id is too long.' });
    else if (!parsed.success)
      errors.push({
        line,
        message: parsed.error.issues
          .map((i) => `${i.path.join('.') || 'row'}: ${i.message}`)
          .join('; '),
      });
    else
      ok.push({
        line,
        row: {
          ...(externalId ? { externalId } : {}),
          statusProvided: get('status') !== undefined,
          lead: parsed.data,
        },
      });
  });
  return { ok, errors };
}

export const crmSettingsSchema = z.strictObject({
  /** Contact details are anonymised after this many days (lead metrics are kept). */
  piiRetentionDays: z.number().int().min(30).max(3650),
  version: z.number().int().min(0),
});
export type CrmSettingsInput = z.infer<typeof crmSettingsSchema>;
export interface CrmSettingsView {
  piiRetentionDays: number;
  version: number;
  lastPurgeAt: string | null;
}
export const DEFAULT_PII_RETENTION_DAYS = 365;

export const conversionQuerySchema = z.strictObject({ from: day, to: day });
export type ConversionQuery = z.infer<typeof conversionQuerySchema>;

export interface FunnelCounts {
  leads: number;
  contacted: number;
  qualified: number;
  /** Leads that booked an appointment / attended it (Phase 20). */
  booked: number;
  attended: number;
  won: number;
  lost: number;
  unqualified: number;
  wonValueMicros: number;
}
export interface FunnelRates {
  /** qualified-or-won share of leads (%). */
  leadQualityRate: number | null;
  /** won share of qualified (%). */
  closeRate: number | null;
  /** won share of all leads (%). */
  leadToCustomerRate: number | null;
  /** booked share of leads (%). */
  bookingRate: number | null;
  /** attended share of booked (%). */
  showRate: number | null;
  /** ad spend ÷ attended appointments. */
  costPerAttendanceMicros: number | null;
  /** ad spend ÷ won customers; null without spend or customers. */
  cacMicros: number | null;
  /** CRM revenue from won deals ÷ ad spend. */
  crmRoas: number | null;
}
export interface ConversionRow {
  platform: AdPlatform | null;
  externalCampaignId: string | null;
  campaignName: string | null;
  currency: string;
  spendMicros: number;
  counts: FunnelCounts;
  rates: FunnelRates;
}
export interface ConversionAnalysis {
  range: { from: string; to: string };
  mock: boolean;
  attributionModel: 'last_touch_campaign';
  totals: ConversionRow;
  byCampaign: ConversionRow[];
  bySource: { source: LeadSource; counts: FunnelCounts }[];
}

export const emptyFunnel = (): FunnelCounts => ({
  leads: 0,
  contacted: 0,
  qualified: 0,
  booked: 0,
  attended: 0,
  won: 0,
  lost: 0,
  unqualified: 0,
  wonValueMicros: 0,
});

const pct = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 10000) / 100 : null);
export function funnelRates(c: FunnelCounts, spendMicros: number): FunnelRates {
  return {
    leadQualityRate: pct(c.qualified, c.leads),
    closeRate: pct(c.won, c.qualified),
    leadToCustomerRate: pct(c.won, c.leads),
    bookingRate: pct(c.booked, c.leads),
    showRate: pct(c.attended, c.booked),
    costPerAttendanceMicros:
      c.attended > 0 && spendMicros > 0 ? Math.round(spendMicros / c.attended) : null,
    cacMicros: c.won > 0 && spendMicros > 0 ? Math.round(spendMicros / c.won) : null,
    crmRoas: spendMicros > 0 ? Math.round((c.wonValueMicros / spendMicros) * 100) / 100 : null,
  };
}

/** Adds one lead to a funnel. "qualified" counts every lead that ever reached qualified. */
export function addToFunnel(
  f: FunnelCounts,
  l: {
    status: LeadStatus;
    qualified: boolean;
    valueMicros: number;
    booked?: boolean;
    attended?: boolean;
  },
): void {
  f.leads++;
  if (l.status !== 'new') f.contacted++;
  if (l.qualified) f.qualified++;
  // Attending implies the appointment was booked, even if only attendance was recorded.
  if (l.booked || l.attended) f.booked++;
  if (l.attended) f.attended++;
  if (l.status === 'won') {
    f.won++;
    f.wonValueMicros += l.valueMicros;
  }
  if (l.status === 'lost') f.lost++;
  if (l.status === 'unqualified') f.unqualified++;
}

export const leadValueMicros = (v: number | undefined) => (v === undefined ? 0 : toMicros(v));

/** Inbound lead webhooks (ADR-0032). */
export const LEAD_HOOK_KINDS = ['snapchat', 'generic'] as const;
export type LeadHookKind = (typeof LEAD_HOOK_KINDS)[number];
export interface LeadHookView {
  id: string;
  kind: LeadHookKind;
  name: string;
  connectionId: string | null;
  mock: boolean;
  status: 'active' | 'disabled';
  receivedCount: number;
  rejectedCount: number;
  lastReceivedAt: string | null;
  createdAt: string;
}
/** Returned once at creation: the URL token and the signing secret are never shown again. */
export interface LeadHookCreated {
  hook: LeadHookView;
  url: string;
  /** Present when this system generated the secret; Snapchat-issued secrets stay server-side. */
  secret?: string;
  /** Lead forms registered on the platform (live Snapchat connections). */
  forms?: number;
}
export const leadHookStatusSchema = z.strictObject({ status: z.enum(['active', 'disabled']) });

/** CRM connectors (Phase 20, ADR-0033). */
export const CRM_PROVIDERS = ['hubspot', 'zoho', 'salesforce'] as const;
export type CrmProvider = (typeof CRM_PROVIDERS)[number];
/** Funnel stages a CRM status value can map to. */
export const LEAD_STAGES = [
  'new',
  'contacted',
  'qualified',
  'unqualified',
  'booked',
  'attended',
  'won',
  'lost',
] as const;
export type LeadStage = (typeof LEAD_STAGES)[number];
export const ZOHO_DATA_CENTERS = ['com', 'eu', 'in', 'com.au', 'jp', 'com.cn', 'ca'] as const;

const fieldName = z
  .string()
  .trim()
  .regex(/^[A-Za-z][A-Za-z0-9_]{0,79}$/, 'CRM field API name');
export const crmMappingSchema = z.strictObject({
  /** Field holding the lead status (default per provider). */
  statusField: fieldName.optional(),
  /** CRM status value (case-insensitive) → funnel stage. Unmapped values keep the stage. */
  statusMap: z
    .record(z.string().trim().min(1).max(100), z.enum(LEAD_STAGES))
    .refine((m) => Object.keys(m).length <= 100, 'at most 100 entries')
    .default({}),
  /** Field holding the ad platform campaign id (for example a UTM campaign field). */
  campaignField: fieldName.optional(),
  /** Field naming the ad platform (meta, tiktok, snapchat, google); values are matched loosely. */
  platformField: fieldName.optional(),
  /** Field holding the deal / lead value. */
  valueField: fieldName.optional(),
  /** Optional boolean or date fields marking a booked / attended appointment. */
  bookedField: fieldName.optional(),
  attendedField: fieldName.optional(),
});
export type CrmMapping = z.infer<typeof crmMappingSchema>;

const currencyCode = z
  .string()
  .regex(/^[A-Z]{3}$/, 'ISO 4217 currency code')
  .default('USD');
export const crmConnectionCreateSchema = z.discriminatedUnion('provider', [
  z.strictObject({
    provider: z.literal('hubspot'),
    name: z.string().trim().min(1).max(120),
    mapping: crmMappingSchema.default({ statusMap: {} }),
    currency: currencyCode,
    /** HubSpot private / service app access token (scope crm.objects.contacts.read). */
    accessToken: z.string().trim().min(10).max(500),
  }),
  z.strictObject({
    provider: z.literal('zoho'),
    name: z.string().trim().min(1).max(120),
    mapping: crmMappingSchema.default({ statusMap: {} }),
    currency: currencyCode,
    dataCenter: z.enum(ZOHO_DATA_CENTERS),
    clientId: z.string().trim().min(5).max(200),
    clientSecret: z.string().trim().min(5).max(200),
    /** Self-client refresh token with scope ZohoCRM.modules.leads.READ. */
    refreshToken: z.string().trim().min(10).max(500),
  }),
  z.strictObject({
    provider: z.literal('salesforce'),
    name: z.string().trim().min(1).max(120),
    mapping: crmMappingSchema.default({ statusMap: {} }),
    currency: currencyCode,
    /** My Domain URL, for example https://acme.my.salesforce.com */
    instanceUrl: z
      .url({ protocol: /^https$/ })
      .regex(
        /^https:\/\/[a-z0-9-]+(\.[a-z0-9-]+)*\.(my\.salesforce\.com|salesforce\.com)\/?$/i,
        'Salesforce My Domain URL',
      ),
    clientId: z.string().trim().min(5).max(300),
    clientSecret: z.string().trim().min(5).max(300),
  }),
]);
export type CrmConnectionCreate = z.infer<typeof crmConnectionCreateSchema>;
export const crmConnectionUpdateSchema = z.strictObject({
  name: z.string().trim().min(1).max(120).optional(),
  mapping: crmMappingSchema.optional(),
  autoSync: z.boolean().optional(),
});
export type CrmConnectionUpdate = z.infer<typeof crmConnectionUpdateSchema>;
export interface CrmConnectionView {
  id: string;
  provider: CrmProvider;
  name: string;
  status: 'active' | 'error';
  mapping: CrmMapping;
  /** Non-secret settings: Zoho data center, Salesforce instance URL. */
  settings: Record<string, string>;
  autoSync: boolean;
  lastSyncAt: string | null;
  lastError: string;
  createdAt: string;
}
export interface CrmSyncResult {
  created: number;
  updated: number;
  skipped: number;
}

/**
 * Generic signed lead webhook body (ADR-0033): up to 500 events. An event creates the lead or
 * moves it along the funnel; omitted fields keep their stored values.
 */
export const leadEventSchema = z.strictObject({
  externalId: z.string().trim().min(1).max(120),
  stage: z.enum(LEAD_STAGES).optional(),
  occurredAt: z.iso.datetime({ offset: true }).optional(),
  name: optText(200),
  email: z.email().max(254).optional(),
  phone: z
    .string()
    .trim()
    .regex(/^\+?[0-9 ()-]{5,25}$/, 'phone number')
    .optional(),
  company: optText(200),
  platform: z.enum(AD_PLATFORMS).optional(),
  campaignId: optText(120),
  value: z.number().min(0).max(1e9).optional(),
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .optional(),
});
export type LeadEvent = z.infer<typeof leadEventSchema>;
export const leadEventsSchema = z.strictObject({
  events: z.array(leadEventSchema).min(1).max(500),
});
export const leadHookCreateSchema = z.strictObject({
  name: z.string().trim().min(1).max(120),
  currency: currencyCode,
});

/** Stage → stored status and appointment flags. */
export function stageToLead(stage: LeadStage): {
  status?: LeadStatus;
  booked?: boolean;
  attended?: boolean;
} {
  switch (stage) {
    case 'booked':
      return { booked: true };
    case 'attended':
      return { booked: true, attended: true };
    default:
      return { status: stage };
  }
}

/** Maps generic webhook events to import rows (same validation as any other lead). */
export function eventsToRows(events: readonly LeadEvent[], currency: string): LeadImportRow[] {
  return events.map((e) => {
    const s = e.stage ? stageToLead(e.stage) : {};
    const contact: LeadContact = {
      ...(e.name ? { name: e.name } : {}),
      ...(e.email ? { email: e.email } : {}),
      ...(e.phone ? { phone: e.phone } : {}),
      ...(e.company ? { company: e.company } : {}),
    };
    return {
      externalId: e.externalId,
      statusProvided: s.status !== undefined,
      lead: {
        contact,
        status: s.status ?? 'new',
        currency: e.currency ?? currency,
        ...(e.platform ? { platform: e.platform } : {}),
        ...(e.campaignId ? { externalCampaignId: e.campaignId } : {}),
        ...(e.value !== undefined ? { value: e.value } : {}),
        // New leads take the event date; updates never change the stored lead date.
        ...(e.occurredAt ? { leadDate: e.occurredAt.slice(0, 10) } : {}),
        ...(s.booked !== undefined ? { booked: s.booked } : {}),
        ...(s.attended !== undefined ? { attended: s.attended } : {}),
      },
    };
  });
}
