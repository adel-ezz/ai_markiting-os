/**
 * Founder knowledge files (Phase 23, ADR-0036): expertise from CSV / Excel / PDF text, and past
 * campaign performance from CSV / Excel for historical replay through the intelligence engine.
 *
 * Pure mapping only; file decoding (XLSX, PDF) happens in the API. Imported expertise always
 * arrives as disabled drafts: a note or document is never treated as a rule until the founder
 * reviews, scopes (platform / objective / industry tags) and enables it.
 */
import { z } from 'zod';
import { emptyTotals, type MetricTotals } from './analytics.js';
import { emptyFunnel } from './crm.js';
import {
  EXPERTISE_KINDS,
  expertiseInputSchema,
  type ExpertiseInput,
  type IntelCampaign,
} from './intelligence.js';
import { OBJECTIVES, type Objective } from './objectives.js';

export const KNOWLEDGE_IMPORT_MAX_ROWS = 5000;

export interface ImportRowError {
  /** 1-based data row (the header is row 0). */
  row: number;
  message: string;
}

const norm = (h: string) =>
  h
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
const list = (v: string | undefined) =>
  (v ?? '')
    .split(/[;|]/)
    .map((x) => x.trim())
    .filter(Boolean);

function header(rows: string[][]): { idx: Map<string, number>; data: string[][] } {
  const [head = [], ...data] = rows;
  return { idx: new Map(head.map((h, i) => [norm(h), i])), data };
}

// ---- expertise ---------------------------------------------------------------------------------
export const EXPERTISE_FILE_COLUMNS = [
  'kind',
  'title',
  'body',
  'platforms',
  'objectives',
  'industries',
  'categories',
  'benchmark_kpi',
  'benchmark_good',
  'benchmark_poor',
] as const;

export const knowledgeFileSchema = z.strictObject({
  format: z.enum(['csv', 'xlsx', 'pdf']),
  /** CSV text, or base64 for .xlsx and .pdf (the JSON body limit keeps files under ~700 KB). */
  content: z.string().min(1).max(2_000_000),
  fileName: z.string().trim().min(1).max(160),
});
export type KnowledgeFile = z.infer<typeof knowledgeFileSchema>;

export interface KnowledgeImportResult {
  /** Entries created, all disabled drafts awaiting review. */
  drafts: number;
  errors: ImportRowError[];
}

/** One entry per row; list cells use ";" or "|". Invalid rows are reported, never guessed. */
export function expertiseFromTable(rows: string[][]): {
  entries: ExpertiseInput[];
  errors: ImportRowError[];
} {
  const { idx, data } = header(rows);
  const cell = (r: string[], c: string) => {
    const i = idx.get(c);
    return i === undefined ? undefined : (r[i] ?? '').trim();
  };
  const errors: ImportRowError[] = [];
  const entries: ExpertiseInput[] = [];
  if (!idx.has('title') || !idx.has('body'))
    return { entries, errors: [{ row: 0, message: 'Columns "title" and "body" are required.' }] };
  data.slice(0, KNOWLEDGE_IMPORT_MAX_ROWS).forEach((r, i) => {
    const kpi = cell(r, 'benchmark_kpi');
    const kindRaw = (cell(r, 'kind') ?? '').toLowerCase().replace(/\s+/g, '_');
    const candidate = {
      kind: kindRaw || (kpi ? 'benchmark' : 'principle'),
      title: cell(r, 'title') ?? '',
      body: cell(r, 'body') ?? '',
      tags: {
        platforms: list(cell(r, 'platforms')).map((x) => x.toLowerCase()),
        objectives: list(cell(r, 'objectives')).map((x) => x.toLowerCase()),
        industries: list(cell(r, 'industries')),
        categories: list(cell(r, 'categories')).map((x) => x.toLowerCase()),
      },
      ...(kpi
        ? {
            benchmark: {
              kpi: kpi.toLowerCase(),
              good: Number(cell(r, 'benchmark_good')),
              poor: Number(cell(r, 'benchmark_poor')),
            },
          }
        : {}),
      enabled: false,
    };
    const p = expertiseInputSchema.safeParse(candidate);
    if (p.success) entries.push(p.data);
    else
      errors.push({
        row: i + 1,
        message: p.error.issues
          .slice(0, 3)
          .map((x) => `${x.path.join('.') || 'row'}: ${x.message}`)
          .join('; '),
      });
  });
  if (data.length > KNOWLEDGE_IMPORT_MAX_ROWS)
    errors.push({
      row: KNOWLEDGE_IMPORT_MAX_ROWS + 1,
      message: 'Row limit reached; rest ignored.',
    });
  return { entries, errors };
}

const BODY_MAX = 4000;
/**
 * Document text (e.g. extracted from a PDF) becomes one or more disabled "principle" drafts,
 * split at paragraph boundaries so each fits the entry body limit.
 */
export function expertiseFromText(title: string, text: string): ExpertiseInput[] {
  const clean = text
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (clean.length < 10) return [];
  const parts: string[] = [];
  let cur = '';
  for (const para of clean.split(/\n\n/)) {
    for (let p = para; p.length;) {
      const room = BODY_MAX - (cur ? cur.length + 2 : 0);
      if (p.length <= room) {
        cur = cur ? `${cur}\n\n${p}` : p;
        p = '';
      } else if (cur) {
        parts.push(cur);
        cur = '';
      } else {
        parts.push(p.slice(0, BODY_MAX));
        p = p.slice(BODY_MAX);
      }
    }
  }
  if (cur) parts.push(cur);
  const base =
    title
      .replace(/\.[A-Za-z0-9]{2,5}$/, '')
      .trim()
      .slice(0, 140) || 'Imported document';
  return parts
    .filter((b) => b.length >= 10)
    .slice(0, 50)
    .map((body, i, all) => ({
      kind: EXPERTISE_KINDS[0],
      title: (all.length > 1 ? `${base} (${String(i + 1)}/${String(all.length)})` : base).padEnd(
        3,
        '.',
      ),
      body,
      tags: { platforms: [], objectives: [], industries: [], categories: [] },
      enabled: false,
    }));
}

// ---- historical performance --------------------------------------------------------------------
export const PERFORMANCE_IMPORT_COLUMNS = [
  'platform',
  'campaign',
  'objective',
  'from',
  'to',
  'currency',
  'spend',
  'impressions',
  'reach',
  'clicks',
  'leads',
  'purchases',
  'installs',
  'revenue',
  'qualified',
  'booked',
  'attended',
  'won',
  'won_value',
] as const;

export const performanceImportSchema = z.strictObject({
  format: z.enum(['csv', 'xlsx']),
  content: z.string().min(1).max(2_000_000),
  label: z.string().trim().min(1).max(120),
});
export type PerformanceImport = z.infer<typeof performanceImportSchema>;

const ISO = /^\d{4}-\d{2}-\d{2}$/;
/** ISO date, or an Excel serial day number (1900 date system). */
export function importDate(v: string): string | null {
  const s = v.trim();
  if (ISO.test(s)) {
    // Round-trip check: Date silently rolls 2026-02-30 over to March.
    const d = new Date(`${s}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s ? s : null;
  }
  if (/^\d{5}(\.\d+)?$/.test(s))
    return new Date(Date.UTC(1899, 11, 30) + Math.floor(Number(s)) * 86_400_000)
      .toISOString()
      .slice(0, 10);
  return null;
}

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 60) || 'campaign';

/**
 * Aggregates rows (one per campaign and period, or per day) into campaigns the intelligence
 * engine can analyse. CRM columns (qualified … won_value) become funnel counts when present.
 */
export function campaignsFromPerformanceTable(rows: string[][]): {
  campaigns: IntelCampaign[];
  range: { from: string; to: string } | null;
  errors: ImportRowError[];
} {
  const { idx, data } = header(rows);
  const errors: ImportRowError[] = [];
  for (const c of ['campaign', 'spend', 'from', 'to', 'currency'])
    if (!idx.has(c))
      return {
        campaigns: [],
        range: null,
        errors: [{ row: 0, message: `Column "${c}" is required.` }],
      };
  const cell = (r: string[], c: string) => {
    const i = idx.get(c);
    return i === undefined ? '' : (r[i] ?? '').trim();
  };
  const num = (r: string[], c: string): number | null => {
    const v = cell(r, c).replace(/,/g, '');
    if (v === '') return 0;
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 && n <= 1e12 ? n : null;
  };
  const hasCrm = ['qualified', 'booked', 'attended', 'won', 'won_value'].some((c) => idx.has(c));
  const by = new Map<string, IntelCampaign>();
  const span = { from: '', to: '' };
  data.slice(0, KNOWLEDGE_IMPORT_MAX_ROWS).forEach((r, i) => {
    if (r.every((v) => v.trim() === '')) return;
    const row = i + 1;
    const name = cell(r, 'campaign');
    const f = importDate(cell(r, 'from'));
    const t = importDate(cell(r, 'to'));
    const currency = cell(r, 'currency').toUpperCase();
    const objRaw = cell(r, 'objective').toLowerCase().replace(/\s+/g, '_');
    const objective: Objective | null = (OBJECTIVES as readonly string[]).includes(objRaw)
      ? (objRaw as Objective)
      : null;
    const metrics = Object.fromEntries(
      PERFORMANCE_IMPORT_COLUMNS.slice(6).map((c) => [c, num(r, c)]),
    ) as Record<(typeof PERFORMANCE_IMPORT_COLUMNS)[number], number | null>;
    const bad = Object.entries(metrics).find(([, v]) => v === null);
    const problem = !name
      ? 'campaign is empty'
      : !f || !t || f > t
        ? 'from/to must be dates (YYYY-MM-DD) with from ≤ to'
        : !/^[A-Z]{3}$/.test(currency)
          ? 'currency must be a 3-letter code'
          : objRaw && !objective
            ? `unknown objective "${objRaw}"`
            : bad
              ? `${bad[0]} must be a non-negative number`
              : null;
    if (problem || !f || !t) {
      errors.push({ row, message: problem ?? 'invalid row' });
      return;
    }
    const m = (k: (typeof PERFORMANCE_IMPORT_COLUMNS)[number]) => metrics[k] ?? 0;
    const platform = (cell(r, 'platform').toLowerCase() || 'imported').slice(0, 30);
    const key = `${platform}:${name.toLowerCase()}`;
    let c = by.get(key);
    if (!c) {
      c = {
        platform,
        campaignId: `hist-${slug(name)}`,
        campaignName: name.slice(0, 200),
        objective,
        currency,
        mock: false,
        dailyBudgetMicros: null,
        totals: emptyTotals(),
        crm: hasCrm ? emptyFunnel() : null,
        fatigue: null,
        audiences: [],
      };
      by.set(key, c);
    } else if (c.currency !== currency) {
      errors.push({ row, message: 'currency differs from earlier rows of this campaign' });
      return;
    }
    if (!c.objective && objective) c.objective = objective;
    const add: Partial<MetricTotals> = {
      impressions: m('impressions'),
      reach: m('reach'),
      clicks: m('clicks'),
      leads: m('leads'),
      purchases: m('purchases'),
      installs: m('installs'),
      spendMicros: Math.round(m('spend') * 1e6),
      revenueMicros: Math.round(m('revenue') * 1e6),
    };
    for (const [k, v] of Object.entries(add))
      (c.totals as unknown as Record<string, number>)[k] =
        ((c.totals as unknown as Record<string, number>)[k] ?? 0) + v;
    if (c.crm) {
      c.crm.leads += m('leads');
      c.crm.qualified += m('qualified');
      c.crm.booked += m('booked');
      c.crm.attended += m('attended');
      c.crm.won += m('won');
      c.crm.wonValueMicros += Math.round(m('won_value') * 1e6);
    }
    if (!span.from || f < span.from) span.from = f;
    if (!span.to || t > span.to) span.to = t;
  });
  if (data.length > KNOWLEDGE_IMPORT_MAX_ROWS)
    errors.push({
      row: KNOWLEDGE_IMPORT_MAX_ROWS + 1,
      message: 'Row limit reached; rest ignored.',
    });
  return {
    campaigns: [...by.values()],
    range: span.from ? { ...span } : null,
    errors,
  };
}
