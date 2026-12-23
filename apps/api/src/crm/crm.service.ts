import { randomUUID } from 'node:crypto';
import { Injectable, type OnModuleInit } from '@nestjs/common';
import { and, desc, eq, gte, inArray, isNull, lt, lte, sql } from 'drizzle-orm';
import {
  addToFunnel,
  DEFAULT_PII_RETENTION_DAYS,
  emptyFunnel,
  ErrorCode,
  funnelRates,
  LEAD_SOURCES,
  leadValueMicros,
  leadCreateSchema,
  mapLeadCsv,
  type LeadImportRow,
  maskContact,
  parseCsv,
  Permission,
  QUALIFIED_STATUSES,
  scoreLead,
  type AdPlatform,
  type ConversionAnalysis,
  type ConversionRow,
  type CrmSettingsInput,
  type CrmSettingsView,
  type FunnelCounts,
  type LeadContact,
  leadContactSchema,
  type LeadCreate,
  type LeadImportResult,
  type LeadListQuery,
  type LeadSource,
  type LeadStatus,
  type LeadUpdate,
  type LeadView,
} from '@amos/shared';
import { AppException } from '../common/errors/app.exception.js';
import type { RequestMeta } from '../common/http/request-meta.js';
import { AuditService } from '../audit/audit.service.js';
import { Db, type Tx } from '../database/db.service.js';
import { adInsights, crmSettings, leads } from '../database/schema/index.js';
import { JobsService, type Job } from '../jobs/jobs.service.js';
import { SecretVault } from '../security/secret-vault.service.js';
import { MockCrmAdapter, type CrmAdapter } from './crm-adapter.js';
import { excelSerialToIso, readXlsx, XlsxError } from '../common/files/xlsx.js';

export interface CrmActor {
  companyId: string;
  userId: string;
  permissions: readonly string[];
  meta: RequestMeta;
}
type Row = typeof leads.$inferSelect;
const SYSTEM_META: RequestMeta = { ip: null, userAgent: 'amos-scheduler', requestId: 'scheduler' };
const DAY_MS = 86_400_000;
const today = () => new Date().toISOString().slice(0, 10);
const piiContext = (companyId: string, leadId: string) => `lead:${companyId}:${leadId}`;
const isQualified = (s: LeadStatus) => QUALIFIED_STATUSES.includes(s);

/** Per-campaign CRM counts used by analytics KPIs (lead quality rate, CAC). */
export interface CrmCampaignCounts {
  crmLeads: number;
  qualifiedLeads: number;
  newCustomers: number;
}

/**
 * CRM & lead quality (ADR-0020). Contact details are envelope-encrypted per lead (AAD binds them to
 * company + lead id); readers without crm:manage see masked contacts; retention anonymises
 * contacts while keeping the non-identifying lead record so historical metrics stay correct.
 */
/**
 * Several events for one record in a batch (a webhook sending "booked" then "attended") are
 * folded in order, so each later event only overrides the fields it carries.
 */
export function mergeById(rows: readonly LeadImportRow[]): LeadImportRow[] {
  const out: LeadImportRow[] = [];
  const at = new Map<string, number>();
  for (const r of rows) {
    const i = r.externalId === undefined ? undefined : at.get(r.externalId);
    const prev = i === undefined ? undefined : out[i];
    if (i === undefined || !prev) {
      if (r.externalId !== undefined) at.set(r.externalId, out.length);
      out.push(r);
      continue;
    }
    out[i] = {
      ...prev,
      statusProvided: prev.statusProvided || r.statusProvided,
      lead: {
        ...prev.lead,
        ...r.lead,
        status: r.statusProvided ? r.lead.status : prev.lead.status,
        contact: { ...prev.lead.contact, ...r.lead.contact },
        // The first event's date is the lead date.
        ...(prev.lead.leadDate ? { leadDate: prev.lead.leadDate } : {}),
      },
    };
  }
  return out;
}

@Injectable()
export class CrmService implements OnModuleInit {
  private readonly adapter: CrmAdapter = new MockCrmAdapter();

  constructor(
    private readonly db: Db,
    private readonly audit: AuditService,
    private readonly vault: SecretVault,
    private readonly jobs: JobsService,
  ) {}

  onModuleInit(): void {
    this.jobs.register('lead_retention', async (job) => {
      await this.runRetention(job);
    });
  }

  // ---- personal data -------------------------------------------------------------------------
  private seal(companyId: string, leadId: string, c: LeadContact) {
    if (!Object.values(c).some(Boolean))
      return { piiKeyVersion: null, piiWrappedKey: null, piiCiphertext: null };
    const s = this.vault.encrypt(JSON.stringify(c), piiContext(companyId, leadId));
    return {
      piiKeyVersion: s.keyVersion,
      piiWrappedKey: s.wrappedKey,
      piiCiphertext: s.ciphertext,
    };
  }

  private contactOf(r: Row): LeadContact | null {
    if (r.anonymizedAt || r.piiKeyVersion === null || !r.piiWrappedKey || !r.piiCiphertext)
      return null;
    return JSON.parse(
      this.vault.decrypt(
        { keyVersion: r.piiKeyVersion, wrappedKey: r.piiWrappedKey, ciphertext: r.piiCiphertext },
        piiContext(r.companyId, r.id),
      ),
    ) as LeadContact;
  }

  private view(r: Row, full: boolean, campaignName: string | null): LeadView {
    const c = this.contactOf(r);
    return {
      id: r.id,
      source: r.source,
      mock: r.mock,
      status: r.status,
      platform: r.platform,
      externalCampaignId: r.externalCampaignId,
      campaignName,
      contact: c === null ? null : full ? c : maskContact(c),
      masked: c !== null && !full,
      anonymized: r.anonymizedAt !== null,
      score: r.score,
      scoreReasons: r.scoreReasons,
      valueMicros: r.valueMicros,
      currency: r.currency,
      leadDate: r.leadDate,
      qualifiedAt: r.qualifiedAt?.toISOString() ?? null,
      bookedAt: r.bookedAt?.toISOString() ?? null,
      attendedAt: r.attendedAt?.toISOString() ?? null,
      wonAt: r.wonAt?.toISOString() ?? null,
      notes: r.notes,
      version: r.version,
      createdAt: r.createdAt.toISOString(),
    };
  }

  private newRow(
    actor: CrmActor,
    lead: LeadCreate,
    extra: {
      source: LeadSource;
      externalId?: string | undefined;
      mock?: boolean;
      provider?: string;
    },
  ) {
    const id = randomUUID();
    const valueMicros = leadValueMicros(lead.value);
    const s = scoreLead({
      contact: lead.contact,
      status: lead.status,
      attributed: Boolean(lead.externalCampaignId),
      value: valueMicros,
    });
    const now = new Date();
    return {
      id,
      companyId: actor.companyId,
      source: extra.source,
      provider: extra.provider ?? null,
      externalId: extra.externalId ?? null,
      mock: extra.mock ?? false,
      status: lead.status,
      platform: lead.platform ?? null,
      externalCampaignId: lead.externalCampaignId ?? null,
      ...this.seal(actor.companyId, id, lead.contact),
      score: s.score,
      scoreReasons: s.reasons,
      valueMicros,
      currency: lead.currency,
      leadDate: lead.leadDate ?? today(),
      qualifiedAt: isQualified(lead.status) ? now : null,
      ...appointment({ bookedAt: null, attendedAt: null }, lead, now),
      wonAt: lead.status === 'won' ? now : null,
      notes: lead.notes ?? '',
      createdBy: actor.userId || null,
    };
  }

  private async ensureRetention(tx: Tx, companyId: string) {
    await this.jobs.ensure(tx, {
      companyId,
      kind: 'lead_retention',
      targetId: companyId,
      runAt: new Date(Date.now() + DAY_MS),
    });
  }

  private async campaignNames(tx: Tx, companyId: string, rows: Row[]) {
    const ids = [...new Set(rows.map((r) => r.externalCampaignId).filter((v): v is string => !!v))];
    if (!ids.length) return new Map<string, string>();
    const names = await tx
      .select({
        platform: adInsights.platform,
        campaignId: adInsights.campaignId,
        name: sql<string>`max(${adInsights.campaignName})`,
      })
      .from(adInsights)
      .where(and(eq(adInsights.companyId, companyId), inArray(adInsights.campaignId, ids)))
      .groupBy(adInsights.platform, adInsights.campaignId);
    return new Map(names.map((n) => [`${n.platform}:${n.campaignId}`, n.name]));
  }

  // ---- leads ---------------------------------------------------------------------------------
  async list(actor: CrmActor, q: LeadListQuery): Promise<LeadView[]> {
    const full = actor.permissions.includes(Permission.CRM_MANAGE);
    return this.db.tx(actor, async (tx) => {
      const rows = await tx
        .select()
        .from(leads)
        .where(
          and(
            eq(leads.companyId, actor.companyId),
            q.status ? eq(leads.status, q.status) : undefined,
            q.source ? eq(leads.source, q.source) : undefined,
            q.from ? gte(leads.leadDate, q.from) : undefined,
            q.to ? lte(leads.leadDate, q.to) : undefined,
          ),
        )
        .orderBy(desc(leads.score), desc(leads.leadDate))
        .limit(500);
      const names = await this.campaignNames(tx, actor.companyId, rows);
      return rows.map((r) =>
        this.view(r, full, names.get(`${r.platform ?? ''}:${r.externalCampaignId ?? ''}`) ?? null),
      );
    });
  }

  async create(actor: CrmActor, input: LeadCreate): Promise<LeadView> {
    return this.db.tx(actor, async (tx) => {
      const [r] = await tx
        .insert(leads)
        .values(this.newRow(actor, input, { source: 'manual' }))
        .returning();
      if (!r) throw new Error('insert returned no row');
      await this.ensureRetention(tx, actor.companyId);
      await this.audit.record(
        tx,
        {
          action: 'lead.create',
          companyId: actor.companyId,
          actorUserId: actor.userId,
          targetType: 'lead',
          targetId: r.id,
          metadata: { status: r.status, source: 'manual' },
        },
        actor.meta,
      );
      return this.view(r, true, null);
    });
  }

  private async find(tx: Tx, companyId: string, id: string): Promise<Row> {
    const [r] = await tx
      .select()
      .from(leads)
      .where(and(eq(leads.id, id), eq(leads.companyId, companyId)))
      .for('update')
      .limit(1);
    if (!r) throw new AppException(ErrorCode.NOT_FOUND, 'Lead not found.');
    return r;
  }

  async update(actor: CrmActor, id: string, input: LeadUpdate): Promise<LeadView> {
    return this.db.tx(actor, async (tx) => {
      const cur = await this.find(tx, actor.companyId, id);
      if (cur.version !== input.version)
        throw new AppException(ErrorCode.VERSION_CONFLICT, 'The lead was changed by someone else.');
      const status = input.status ?? cur.status;
      const valueMicros =
        input.value === undefined ? cur.valueMicros : leadValueMicros(input.value);
      const s = scoreLead({
        contact: this.contactOf(cur),
        status,
        attributed: Boolean(cur.externalCampaignId),
        value: valueMicros,
      });
      const now = new Date();
      const [r] = await tx
        .update(leads)
        .set({
          status,
          valueMicros,
          notes: input.notes ?? cur.notes,
          score: s.score,
          scoreReasons: s.reasons,
          qualifiedAt: cur.qualifiedAt ?? (isQualified(status) ? now : null),
          ...appointment(cur, input, now),
          wonAt: status === 'won' ? (cur.wonAt ?? now) : null,
          version: cur.version + 1,
          updatedAt: now,
        })
        .where(eq(leads.id, id))
        .returning();
      if (!r) throw new Error('update returned no row');
      await this.audit.record(
        tx,
        {
          action: 'lead.update',
          companyId: actor.companyId,
          actorUserId: actor.userId,
          targetType: 'lead',
          targetId: id,
          metadata: {
            from: cur.status,
            to: status,
            valueChanged: input.value !== undefined,
            ...(input.booked !== undefined ? { booked: input.booked } : {}),
            ...(input.attended !== undefined ? { attended: input.attended } : {}),
          },
        },
        actor.meta,
      );
      return this.view(r, true, null);
    });
  }

  /** Right to erasure: removes contact details now; the anonymous lead record keeps metrics true. */
  async erase(actor: CrmActor, id: string): Promise<void> {
    await this.db.tx(actor, async (tx) => {
      const cur = await this.find(tx, actor.companyId, id);
      await tx
        .update(leads)
        .set({
          piiKeyVersion: null,
          piiWrappedKey: null,
          piiCiphertext: null,
          notes: '',
          anonymizedAt: cur.anonymizedAt ?? new Date(),
          version: cur.version + 1,
        })
        .where(eq(leads.id, id));
      await this.audit.record(
        tx,
        {
          action: 'lead.erase',
          companyId: actor.companyId,
          actorUserId: actor.userId,
          targetType: 'lead',
          targetId: id,
          metadata: {},
        },
        actor.meta,
      );
    });
  }

  async remove(actor: CrmActor, id: string): Promise<void> {
    await this.db.tx(actor, async (tx) => {
      await this.find(tx, actor.companyId, id);
      await tx.delete(leads).where(eq(leads.id, id));
      await this.audit.record(
        tx,
        {
          action: 'lead.delete',
          companyId: actor.companyId,
          actorUserId: actor.userId,
          targetType: 'lead',
          targetId: id,
          metadata: {},
        },
        actor.meta,
      );
    });
  }

  /** CSV import: invalid rows are reported by line; rows with an external_id update in place. */
  importCsv(actor: CrmActor, csv: string): Promise<LeadImportResult> {
    return this.importTable(actor, parseCsv(csv), 'csv');
  }

  /** Excel (.xlsx) import: first worksheet, same columns and validation as CSV. */
  importXlsx(actor: CrmActor, base64: string): Promise<LeadImportResult> {
    let rows: string[][];
    try {
      rows = readXlsx(Buffer.from(base64, 'base64'));
    } catch (e) {
      if (e instanceof XlsxError)
        return Promise.resolve({
          created: 0,
          updated: 0,
          errors: [{ line: 1, message: e.message }],
        });
      throw e;
    }
    const dateCol = rows[0]?.findIndex((h) => h.trim().toLowerCase() === 'lead_date') ?? -1;
    if (dateCol >= 0)
      for (const r of rows.slice(1)) if (r[dateCol]) r[dateCol] = excelSerialToIso(r[dateCol]);
    return this.importTable(actor, rows, 'xlsx');
  }

  private async importTable(
    actor: CrmActor,
    table: string[][],
    format: 'csv' | 'xlsx',
  ): Promise<LeadImportResult> {
    const { ok, errors } = mapLeadCsv(table);
    if (errors.some((e) => e.line === 1)) return { created: 0, updated: 0, errors };
    return this.db.tx(actor, async (tx) => {
      const r = await this.upsertBatch(
        tx,
        actor,
        ok.map((o) => ({
          externalId: o.row.externalId,
          statusProvided: o.row.statusProvided,
          lead: o.row.lead,
        })),
        { source: 'import' },
      );
      await this.ensureRetention(tx, actor.companyId);
      await this.audit.record(
        tx,
        {
          action: 'lead.import',
          companyId: actor.companyId,
          actorUserId: actor.userId,
          targetType: 'company',
          targetId: actor.companyId,
          metadata: { ...r, rejected: errors.length, format },
        },
        actor.meta,
      );
      return { ...r, errors };
    });
  }

  /**
   * Upserts validated rows from a CRM connector or a generic webhook (source "crm", keyed by
   * `provider:externalId`). Rows are re-validated here: callers cannot bypass the lead schema.
   */
  async importRows(
    actor: CrmActor,
    rows: readonly LeadImportRow[],
    o: {
      provider: string;
      mock: boolean;
      audit: { action: string; targetType: string; targetId: string };
    },
  ): Promise<{ created: number; updated: number; skipped: number }> {
    const valid: LeadImportRow[] = [];
    for (const r of mergeById(rows.slice(0, 5000))) {
      const lead = leadCreateSchema.safeParse(r.lead);
      if (lead.success && r.externalId && r.externalId.length <= 120)
        valid.push({ ...r, externalId: `${o.provider}:${r.externalId}`, lead: lead.data });
    }
    const unique = mergeById(rows.slice(0, 5000)).length;
    const skipped = unique - valid.length + Math.max(0, rows.length - 5000);
    if (!valid.length) return { created: 0, updated: 0, skipped };
    return this.db.tx(actor, async (tx) => {
      const r = await this.upsertBatch(tx, actor, valid, {
        source: 'crm',
        mock: o.mock,
        provider: o.provider,
      });
      await this.ensureRetention(tx, actor.companyId);
      await this.audit.record(
        tx,
        {
          action: o.audit.action,
          companyId: actor.companyId,
          actorUserId: actor.userId || null,
          targetType: o.audit.targetType,
          targetId: o.audit.targetId,
          metadata: { ...r, skipped, mock: o.mock },
        },
        actor.meta,
      );
      return { ...r, skipped };
    });
  }

  private async upsertBatch(
    tx: Tx,
    actor: CrmActor,
    items: { externalId?: string | undefined; statusProvided?: boolean; lead: LeadCreate }[],
    extra: { source: LeadSource; mock?: boolean; provider?: string },
  ): Promise<{ created: number; updated: number }> {
    const ids = items.map((i) => i.externalId).filter((v): v is string => !!v);
    const existing = new Map<string, Row>();
    for (let i = 0; i < ids.length; i += 1000) {
      const rows = await tx
        .select()
        .from(leads)
        .where(
          and(
            eq(leads.companyId, actor.companyId),
            eq(leads.source, extra.source),
            inArray(leads.externalId, ids.slice(i, i + 1000)),
          ),
        );
      for (const r of rows) if (r.externalId) existing.set(r.externalId, r);
    }
    let created = 0;
    let updated = 0;
    const fresh = [];
    for (const item of items) {
      const cur = item.externalId ? existing.get(item.externalId) : undefined;
      if (!cur) {
        fresh.push(this.newRow(actor, item.lead, { ...extra, externalId: item.externalId }));
        continue;
      }
      // A column absent from the file keeps the stored value (no silent reset to 0).
      const valueMicros =
        item.lead.value === undefined ? cur.valueMicros : leadValueMicros(item.lead.value);
      const status = item.statusProvided === false ? cur.status : item.lead.status;
      const now = new Date();
      const appt = appointment(cur, item.lead, now);
      if (
        cur.status === status &&
        cur.valueMicros === valueMicros &&
        cur.bookedAt?.getTime() === appt.bookedAt?.getTime() &&
        cur.attendedAt?.getTime() === appt.attendedAt?.getTime()
      )
        continue;
      const s = scoreLead({
        contact: this.contactOf(cur),
        status,
        attributed: Boolean(cur.externalCampaignId),
        value: valueMicros,
      });
      await tx
        .update(leads)
        .set({
          status,
          valueMicros,
          score: s.score,
          scoreReasons: s.reasons,
          ...appt,
          qualifiedAt: cur.qualifiedAt ?? (isQualified(status) ? now : null),
          wonAt: status === 'won' ? (cur.wonAt ?? now) : null,
          version: cur.version + 1,
          updatedAt: now,
        })
        .where(eq(leads.id, cur.id));
      updated++;
    }
    for (let i = 0; i < fresh.length; i += 500) {
      const inserted = await tx
        .insert(leads)
        .values(fresh.slice(i, i + 500))
        .onConflictDoNothing()
        .returning({ id: leads.id });
      created += inserted.length;
    }
    return { created, updated };
  }

  /**
   * Lead-form submissions pulled from a connected ad platform (source "ads", Phase 15). Upserted by
   * the platform's lead id; contact fields are validated and encrypted like any other lead, and
   * invalid values are dropped rather than stored. Attribution uses the platform campaign id.
   */
  async importPlatformLeads(
    actor: CrmActor,
    input: {
      platform: AdPlatform;
      currency: string;
      mock: boolean;
      items: {
        externalId: string;
        createdAt: string;
        campaignId: string | null;
        fields: Record<string, string>;
      }[];
    },
  ): Promise<{ created: number; updated: number }> {
    const pickField = (f: Record<string, string>, ...keys: string[]) => {
      for (const k of keys) if (f[k]?.trim()) return f[k].trim();
      return undefined;
    };
    const items = input.items.slice(0, 5000).map((l) => {
      const raw = {
        name:
          pickField(l.fields, 'full_name', 'name') ??
          [pickField(l.fields, 'first_name'), pickField(l.fields, 'last_name')]
            .filter(Boolean)
            .join(' '),
        email: pickField(l.fields, 'email', 'work_email'),
        phone: pickField(l.fields, 'phone_number', 'phone'),
        company: pickField(l.fields, 'company_name', 'company'),
      };
      const contact: LeadContact = {};
      for (const [k, v] of Object.entries(raw)) {
        if (!v) continue;
        const one = leadContactSchema.safeParse({ [k]: v });
        if (one.success) Object.assign(contact, one.data);
      }
      const day = /^\d{4}-\d{2}-\d{2}/.exec(l.createdAt)?.[0];
      return {
        externalId: `${input.platform}:${l.externalId}`.slice(0, 200),
        statusProvided: false,
        lead: {
          contact,
          status: 'new' as const,
          platform: input.platform,
          ...(l.campaignId ? { externalCampaignId: l.campaignId.slice(0, 120) } : {}),
          currency: input.currency,
          ...(day ? { leadDate: day } : {}),
        },
      };
    });
    if (!items.length) return { created: 0, updated: 0 };
    return this.db.tx(actor, async (tx) => {
      const r = await this.upsertBatch(tx, actor, items, {
        source: 'ads',
        mock: input.mock,
        provider: input.platform,
      });
      await this.ensureRetention(tx, actor.companyId);
      await this.audit.record(
        tx,
        {
          action: 'crm.platform_leads_import',
          companyId: actor.companyId,
          actorUserId: actor.userId || null,
          targetType: 'ad_platform',
          targetId: input.platform,
          metadata: { ...r, mock: input.mock },
        },
        actor.meta,
      );
      return r;
    });
  }

  /** Read-only sync from the (mock) CRM, attributed to synced ad campaigns of the last 30 days. */
  async syncMock(actor: CrmActor): Promise<{ created: number; updated: number; mock: boolean }> {
    const since = new Date(Date.now() - 30 * DAY_MS).toISOString().slice(0, 10);
    const hints = await this.db.tx(actor, (tx) =>
      tx
        .select({
          platform: adInsights.platform,
          campaignId: adInsights.campaignId,
          leads: sql<string>`sum(${adInsights.leads})`,
          currency: sql<string>`max(${adInsights.currency})`,
        })
        .from(adInsights)
        .where(and(eq(adInsights.companyId, actor.companyId), gte(adInsights.day, since)))
        .groupBy(adInsights.platform, adInsights.campaignId),
    );
    const fetched = await this.adapter.fetchLeads({
      campaigns: hints.map((h) => ({ ...h, leads: Number(h.leads) })),
      today: today(),
    });
    return this.db.tx(actor, async (tx) => {
      const r = await this.upsertBatch(
        tx,
        actor,
        fetched.map((l) => ({
          externalId: l.externalId,
          lead: {
            contact: l.contact,
            status: l.status,
            ...(l.platform ? { platform: l.platform as AdPlatform } : {}),
            ...(l.externalCampaignId ? { externalCampaignId: l.externalCampaignId } : {}),
            value: l.valueMicros / 1_000_000,
            currency: l.currency,
            leadDate: l.leadDate,
          },
        })),
        { source: 'crm', mock: this.adapter.mock, provider: this.adapter.provider },
      );
      await this.ensureRetention(tx, actor.companyId);
      await this.audit.record(
        tx,
        {
          action: 'crm.sync',
          companyId: actor.companyId,
          actorUserId: actor.userId,
          targetType: 'company',
          targetId: actor.companyId,
          metadata: { provider: this.adapter.provider, mock: this.adapter.mock, ...r },
        },
        actor.meta,
      );
      return { ...r, mock: this.adapter.mock };
    });
  }

  // ---- analysis ------------------------------------------------------------------------------
  /** Lead counts per `platform:campaignId` for leads dated in the range (cohort view). */
  async campaignCounts(
    actor: { companyId: string; userId: string },
    f: { from: string; to: string },
  ): Promise<Map<string, CrmCampaignCounts> | null> {
    const rows = await this.db.tx(actor, (tx) =>
      tx
        .select({
          platform: leads.platform,
          campaignId: leads.externalCampaignId,
          crmLeads: sql<string>`count(*)`,
          qualifiedLeads: sql<string>`count(${leads.qualifiedAt})`,
          newCustomers: sql<string>`count(*) filter (where ${leads.status} = 'won')`,
        })
        .from(leads)
        .where(
          and(
            eq(leads.companyId, actor.companyId),
            gte(leads.leadDate, f.from),
            lte(leads.leadDate, f.to),
          ),
        )
        .groupBy(leads.platform, leads.externalCampaignId),
    );
    if (!rows.length) return null;
    return new Map(
      rows.map((r) => [
        `${r.platform ?? ''}:${r.campaignId ?? ''}`,
        {
          crmLeads: Number(r.crmLeads),
          qualifiedLeads: Number(r.qualifiedLeads),
          newCustomers: Number(r.newCustomers),
        },
      ]),
    );
  }

  async conversion(
    actor: { companyId: string; userId: string },
    f: { from: string; to: string },
  ): Promise<ConversionAnalysis> {
    if (f.to < f.from)
      throw new AppException(ErrorCode.VALIDATION_FAILED, 'The period end is before its start.');
    return this.db.tx(actor, async (tx) => {
      const rows = await tx
        .select({
          source: leads.source,
          mock: leads.mock,
          status: leads.status,
          qualifiedAt: leads.qualifiedAt,
          bookedAt: leads.bookedAt,
          attendedAt: leads.attendedAt,
          valueMicros: leads.valueMicros,
          currency: leads.currency,
          platform: leads.platform,
          campaignId: leads.externalCampaignId,
        })
        .from(leads)
        .where(
          and(
            eq(leads.companyId, actor.companyId),
            gte(leads.leadDate, f.from),
            lte(leads.leadDate, f.to),
          ),
        )
        .limit(100_000);
      const spend = await tx
        .select({
          platform: adInsights.platform,
          campaignId: adInsights.campaignId,
          name: sql<string>`max(${adInsights.campaignName})`,
          currency: sql<string>`max(${adInsights.currency})`,
          mock: sql<boolean>`bool_or(${adInsights.mock})`,
          spendMicros: sql<string>`sum(${adInsights.spendMicros})`,
        })
        .from(adInsights)
        .where(
          and(
            eq(adInsights.companyId, actor.companyId),
            gte(adInsights.day, f.from),
            lte(adInsights.day, f.to),
          ),
        )
        .groupBy(adInsights.platform, adInsights.campaignId);
      const spendBy = new Map(spend.map((s) => [`${s.platform}:${s.campaignId}`, s]));
      const camp = new Map<
        string,
        { counts: FunnelCounts; platform: string | null; id: string | null; currency: string }
      >();
      const bySource = new Map<LeadSource, FunnelCounts>(
        LEAD_SOURCES.map((s) => [s, emptyFunnel()]),
      );
      const total = emptyFunnel();
      for (const l of rows) {
        const key = `${l.platform ?? ''}:${l.campaignId ?? ''}`;
        const entry = camp.get(key) ?? {
          counts: emptyFunnel(),
          platform: l.platform,
          id: l.campaignId,
          currency: l.currency,
        };
        camp.set(key, entry);
        const lead = {
          status: l.status,
          qualified: l.qualifiedAt !== null,
          valueMicros: l.valueMicros,
          booked: l.bookedAt !== null,
          attended: l.attendedAt !== null,
        };
        addToFunnel(entry.counts, lead);
        addToFunnel(total, lead);
        const src = bySource.get(l.source);
        if (src) addToFunnel(src, lead);
      }
      const byCampaign: ConversionRow[] = [...camp.entries()].map(([key, e]) => {
        const s = spendBy.get(key);
        const spendMicros = Number(s?.spendMicros ?? 0);
        return {
          platform: (e.platform as AdPlatform | null) ?? null,
          externalCampaignId: e.id,
          campaignName: s?.name ?? null,
          currency: s?.currency ?? e.currency,
          spendMicros,
          counts: e.counts,
          rates: funnelRates(e.counts, spendMicros),
        };
      });
      byCampaign.sort((a, b) => b.counts.leads - a.counts.leads);
      const attributedSpend = byCampaign.reduce((s, r) => s + r.spendMicros, 0);
      const currencies = [...new Set(byCampaign.map((r) => r.currency))];
      return {
        range: { from: f.from, to: f.to },
        mock: rows.some((r) => r.mock) || spend.some((s) => s.mock),
        attributionModel: 'last_touch_campaign',
        totals: {
          platform: null,
          externalCampaignId: null,
          campaignName: null,
          currency: currencies.length === 1 ? (currencies[0] ?? 'USD') : 'MIXED',
          spendMicros: attributedSpend,
          counts: total,
          rates: funnelRates(total, attributedSpend),
        },
        byCampaign,
        bySource: [...bySource.entries()]
          .filter(([, c]) => c.leads > 0)
          .map(([source, counts]) => ({ source, counts })),
      };
    });
  }

  // ---- retention -----------------------------------------------------------------------------
  async settings(actor: { companyId: string; userId: string }): Promise<CrmSettingsView> {
    const [r] = await this.db.tx(actor, (tx) =>
      tx.select().from(crmSettings).where(eq(crmSettings.companyId, actor.companyId)).limit(1),
    );
    return r
      ? {
          piiRetentionDays: r.piiRetentionDays,
          version: r.version,
          lastPurgeAt: r.lastPurgeAt?.toISOString() ?? null,
        }
      : { piiRetentionDays: DEFAULT_PII_RETENTION_DAYS, version: 0, lastPurgeAt: null };
  }

  async updateSettings(actor: CrmActor, input: CrmSettingsInput): Promise<CrmSettingsView> {
    await this.db.tx(actor, async (tx) => {
      if (input.version === 0) {
        const ins = await tx
          .insert(crmSettings)
          .values({ companyId: actor.companyId, piiRetentionDays: input.piiRetentionDays })
          .onConflictDoNothing()
          .returning();
        if (!ins.length)
          throw new AppException(
            ErrorCode.VERSION_CONFLICT,
            'Settings were changed by someone else.',
          );
      } else {
        const upd = await tx
          .update(crmSettings)
          .set({
            piiRetentionDays: input.piiRetentionDays,
            version: input.version + 1,
            updatedAt: new Date(),
          })
          .where(
            and(eq(crmSettings.companyId, actor.companyId), eq(crmSettings.version, input.version)),
          )
          .returning();
        if (!upd.length)
          throw new AppException(
            ErrorCode.VERSION_CONFLICT,
            'Settings were changed by someone else.',
          );
      }
      // Run a purge soon so a shortened window takes effect promptly.
      await this.jobs.enqueue(tx, {
        companyId: actor.companyId,
        kind: 'lead_retention',
        targetId: actor.companyId,
        runAt: new Date(Date.now() + 60_000),
      });
      await this.audit.record(
        tx,
        {
          action: 'crm.settings.update',
          companyId: actor.companyId,
          actorUserId: actor.userId,
          targetType: 'company',
          targetId: actor.companyId,
          metadata: { piiRetentionDays: input.piiRetentionDays },
        },
        actor.meta,
      );
    });
    return this.settings(actor);
  }

  /** Anonymises contacts older than the retention window, then reschedules itself for tomorrow. */
  async runRetention(job: Job): Promise<number> {
    const actor = { companyId: job.companyId, userId: '' };
    const s = await this.settings(actor);
    const cutoff = new Date(Date.now() - s.piiRetentionDays * DAY_MS).toISOString().slice(0, 10);
    return this.db.tx(actor, async (tx) => {
      const purged = await tx
        .update(leads)
        .set({
          piiKeyVersion: null,
          piiWrappedKey: null,
          piiCiphertext: null,
          notes: '',
          anonymizedAt: new Date(),
        })
        .where(
          and(
            eq(leads.companyId, job.companyId),
            isNull(leads.anonymizedAt),
            lt(leads.leadDate, cutoff),
          ),
        )
        .returning({ id: leads.id });
      await tx
        .insert(crmSettings)
        .values({ companyId: job.companyId, lastPurgeAt: new Date() })
        .onConflictDoUpdate({ target: crmSettings.companyId, set: { lastPurgeAt: new Date() } });
      await this.audit.record(
        tx,
        {
          action: 'crm.retention.purge',
          companyId: job.companyId,
          actorUserId: null,
          targetType: 'company',
          targetId: job.companyId,
          metadata: { anonymized: purged.length, retentionDays: s.piiRetentionDays, cutoff },
        },
        SYSTEM_META,
      );
      await this.jobs.enqueue(tx, {
        companyId: job.companyId,
        kind: 'lead_retention',
        targetId: job.companyId,
        runAt: new Date(Date.now() + DAY_MS),
      });
      return purged.length;
    });
  }
}

/**
 * Appointment timestamps after a change. Omitted flags keep the stored state; attending implies
 * booking; un-booking clears attendance. First-seen timestamps are kept.
 */
export function appointment(
  cur: { bookedAt: Date | null; attendedAt: Date | null },
  change: { booked?: boolean | undefined; attended?: boolean | undefined },
  now: Date,
): { bookedAt: Date | null; attendedAt: Date | null } {
  let bookedAt = cur.bookedAt;
  let attendedAt = cur.attendedAt;
  if (change.booked === true) bookedAt ??= now;
  if (change.booked === false) {
    bookedAt = null;
    attendedAt = null;
  }
  if (change.attended === true) {
    attendedAt ??= now;
    bookedAt ??= now;
  }
  if (change.attended === false) attendedAt = null;
  return { bookedAt, attendedAt };
}
