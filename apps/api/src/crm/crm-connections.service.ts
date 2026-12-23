import { randomUUID } from 'node:crypto';
import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { and, desc, eq } from 'drizzle-orm';
import {
  crmMappingSchema,
  ErrorCode,
  type CrmConnectionCreate,
  type CrmConnectionUpdate,
  type CrmConnectionView,
  type CrmMapping,
  type CrmSyncResult,
} from '@amos/shared';
import { AppException } from '../common/errors/app.exception.js';
import type { RequestMeta } from '../common/http/request-meta.js';
import { AuditService } from '../audit/audit.service.js';
import { ENV, type Env } from '../config/env.js';
import { Db, type Tx } from '../database/db.service.js';
import { crmConnections } from '../database/schema/index.js';
import { AdApiError, type FetchLike } from '../integrations/http/ad-http.js';
import { JobsService, type Job } from '../jobs/jobs.service.js';
import { SecretVault } from '../security/secret-vault.service.js';
import { buildConnector, type CrmCredentials } from './connectors/connectors.js';
import { CrmService, type CrmActor } from './crm.service.js';

export const CRM_SYNC_JOB = 'crm_sync';
/** A new connection back-fills this many days on its first sync. */
const BACKFILL_DAYS = 90;
type Row = typeof crmConnections.$inferSelect;
interface Actor {
  companyId: string;
  userId: string;
  meta: RequestMeta;
}

const credContext = (companyId: string, id: string, provider: string) =>
  `crm_connection:${companyId}:${id}:${provider}`;

function view(r: Row): CrmConnectionView {
  const mapping = crmMappingSchema.safeParse(r.mapping);
  return {
    id: r.id,
    provider: r.provider,
    name: r.name,
    status: r.status,
    mapping: mapping.success ? mapping.data : { statusMap: {} },
    settings: r.settings,
    autoSync: r.autoSync,
    lastSyncAt: r.lastSyncAt?.toISOString() ?? null,
    lastError: r.lastError,
    createdAt: r.createdAt.toISOString(),
  };
}

/** Safe, fixed messages: provider response bodies are never shown or stored. */
function errorMessage(e: unknown): { message: string; fatal: boolean } {
  if (e instanceof AdApiError) {
    switch (e.kind) {
      case 'auth':
        return { message: 'The CRM rejected the stored credentials. Reconnect.', fatal: true };
      case 'permission':
        return { message: 'The CRM credentials lack read access to leads.', fatal: true };
      case 'rate_limit':
        return { message: 'The CRM rate limit was reached; the next sync retries.', fatal: false };
      case 'egress':
        return { message: 'Blocked: the CRM address is not allowed.', fatal: true };
      case 'invalid':
        return {
          message: 'The CRM rejected the request (check the field mapping).',
          fatal: false,
        };
      default:
        return { message: 'The CRM could not be reached; the next sync retries.', fatal: false };
    }
  }
  return { message: 'CRM sync failed.', fatal: false };
}

/**
 * Customer-owned CRM connections (ADR-0033): read-only pulls of changed leads from HubSpot, Zoho
 * or Salesforce into the lead store. Credentials are sealed with the secret vault, bound to the
 * company, connection id and provider. No CRM record is ever written.
 */
@Injectable()
export class CrmConnectionsService implements OnModuleInit {
  /** Test seam: replaces `fetch` for the connectors. */
  fetch: FetchLike | undefined;

  constructor(
    private readonly db: Db,
    private readonly audit: AuditService,
    private readonly vault: SecretVault,
    private readonly crm: CrmService,
    private readonly jobs: JobsService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  onModuleInit(): void {
    this.jobs.register(CRM_SYNC_JOB, (job) => this.runAutoSync(job));
  }

  async list(actor: Actor): Promise<CrmConnectionView[]> {
    const rows = await this.db.tx(actor, (tx) =>
      tx
        .select()
        .from(crmConnections)
        .where(eq(crmConnections.companyId, actor.companyId))
        .orderBy(desc(crmConnections.createdAt)),
    );
    return rows.map(view);
  }

  async create(actor: Actor, input: CrmConnectionCreate): Promise<CrmConnectionView> {
    const id = randomUUID();
    let creds: CrmCredentials;
    const settings: Record<string, string> = { currency: input.currency };
    switch (input.provider) {
      case 'hubspot':
        creds = { provider: 'hubspot', accessToken: input.accessToken };
        break;
      case 'zoho':
        creds = {
          provider: 'zoho',
          clientId: input.clientId,
          clientSecret: input.clientSecret,
          refreshToken: input.refreshToken,
        };
        settings.dataCenter = input.dataCenter;
        break;
      case 'salesforce':
        creds = {
          provider: 'salesforce',
          clientId: input.clientId,
          clientSecret: input.clientSecret,
        };
        settings.instanceUrl = `https://${new URL(input.instanceUrl).hostname}`;
        break;
    }
    const sealed = this.vault.encrypt(
      JSON.stringify(creds),
      credContext(actor.companyId, id, input.provider),
    );
    const row = await this.db.tx(actor, async (tx) => {
      const [r] = await tx
        .insert(crmConnections)
        .values({
          id,
          companyId: actor.companyId,
          provider: input.provider,
          name: input.name,
          settings,
          mapping: input.mapping,
          credKeyVersion: sealed.keyVersion,
          credWrappedKey: sealed.wrappedKey,
          credCiphertext: sealed.ciphertext,
          createdBy: actor.userId || null,
        })
        .returning();
      if (!r) throw new Error('insert failed');
      await this.audit.record(
        tx,
        {
          action: 'crm.connection_create',
          companyId: actor.companyId,
          actorUserId: actor.userId,
          targetType: 'crm_connection',
          targetId: id,
          metadata: { provider: input.provider, ...settings },
        },
        actor.meta,
      );
      await this.schedule(tx, r, 1);
      return r;
    });
    return view(row);
  }

  async update(actor: Actor, id: string, input: CrmConnectionUpdate): Promise<CrmConnectionView> {
    return this.db.tx(actor, async (tx) => {
      const cur = await this.get(tx, actor, id);
      const [r] = await tx
        .update(crmConnections)
        .set({
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.mapping !== undefined ? { mapping: input.mapping } : {}),
          ...(input.autoSync !== undefined ? { autoSync: input.autoSync } : {}),
          updatedAt: new Date(),
        })
        .where(eq(crmConnections.id, cur.id))
        .returning();
      if (!r) throw this.notFound();
      await this.audit.record(
        tx,
        {
          action: 'crm.connection_update',
          companyId: actor.companyId,
          actorUserId: actor.userId,
          targetType: 'crm_connection',
          targetId: id,
          metadata: { fields: Object.keys(input) },
        },
        actor.meta,
      );
      if (r.autoSync) await this.schedule(tx, r, this.env.AD_SYNC_INTERVAL_MINUTES, true);
      else await this.jobs.cancel(tx, r.id, [CRM_SYNC_JOB]);
      return view(r);
    });
  }

  async remove(actor: Actor, id: string): Promise<void> {
    await this.db.tx(actor, async (tx) => {
      const cur = await this.get(tx, actor, id);
      await tx.delete(crmConnections).where(eq(crmConnections.id, cur.id));
      await this.jobs.cancel(tx, cur.id, [CRM_SYNC_JOB]);
      await this.audit.record(
        tx,
        {
          action: 'crm.connection_delete',
          companyId: actor.companyId,
          actorUserId: actor.userId,
          targetType: 'crm_connection',
          targetId: id,
          metadata: { provider: cur.provider },
        },
        actor.meta,
      );
    });
  }

  /** Pulls leads changed since the watermark; the watermark advances only on success. */
  async sync(actor: CrmActor, id: string): Promise<CrmSyncResult> {
    const row = await this.db.tx(actor, (tx) => this.get(tx, actor, id));
    const creds = JSON.parse(
      this.vault.decrypt(
        {
          keyVersion: row.credKeyVersion,
          wrappedKey: row.credWrappedKey,
          ciphertext: row.credCiphertext,
        },
        credContext(row.companyId, row.id, row.provider),
      ),
    ) as CrmCredentials;
    const mapping: CrmMapping = crmMappingSchema.parse(row.mapping);
    const since = row.cursor ?? new Date(Date.now() - BACKFILL_DAYS * 86_400_000);
    const currency = row.settings.currency ?? 'USD';
    try {
      const connector = buildConnector(row.provider, row.settings, creds, {
        ...(this.fetch ? { fetch: this.fetch } : {}),
      });
      const pulled = await connector.pull(since, mapping, currency);
      const r = await this.crm.importRows(actor, pulled.rows, {
        provider: row.provider,
        mock: false,
        audit: { action: 'crm.connection_sync', targetType: 'crm_connection', targetId: row.id },
      });
      await this.db.tx(actor, (tx) =>
        tx
          .update(crmConnections)
          .set({
            status: 'active',
            lastError: '',
            lastSyncAt: new Date(),
            ...(pulled.cursor ? { cursor: pulled.cursor } : {}),
          })
          .where(eq(crmConnections.id, row.id)),
      );
      return r;
    } catch (e) {
      const { message, fatal } = errorMessage(e);
      await this.db.tx(actor, async (tx) => {
        await tx
          .update(crmConnections)
          .set({ lastError: message, ...(fatal ? { status: 'error' as const } : {}) })
          .where(eq(crmConnections.id, row.id));
        await this.audit.record(
          tx,
          {
            action: 'crm.connection_sync_failed',
            companyId: actor.companyId,
            actorUserId: actor.userId || null,
            targetType: 'crm_connection',
            targetId: row.id,
            metadata: { provider: row.provider, error: message },
          },
          actor.meta,
        );
      });
      throw new AppException(ErrorCode.INTEGRATION_FAILED, message);
    }
  }

  async runAutoSync(job: Job): Promise<void> {
    const sys = { companyId: job.companyId, userId: '' };
    const [row] = await this.db.tx(sys, (tx) =>
      tx
        .select()
        .from(crmConnections)
        .where(
          and(eq(crmConnections.id, job.targetId), eq(crmConnections.companyId, job.companyId)),
        ),
    );
    if (!row || !row.autoSync || row.status !== 'active') return;
    const actor: CrmActor = {
      companyId: row.companyId,
      userId: row.createdBy ?? '',
      permissions: [],
      meta: { ip: null, userAgent: 'amos-scheduler', requestId: `job-${job.id}` },
    };
    try {
      await this.sync(actor, row.id);
    } catch {
      // Recorded on the connection by sync(); the schedule continues unless the error is fatal.
    } finally {
      await this.db.tx(sys, (tx) =>
        this.schedule(tx, row, this.env.AD_SYNC_INTERVAL_MINUTES, true),
      );
    }
  }

  private async schedule(tx: Tx, r: Row, minutes: number, reschedule = false) {
    const job = {
      companyId: r.companyId,
      kind: CRM_SYNC_JOB,
      targetId: r.id,
      runAt: new Date(Date.now() + minutes * 60_000),
    };
    if (reschedule) await this.jobs.enqueue(tx, job);
    else await this.jobs.ensure(tx, job);
  }

  private async get(tx: Tx, actor: { companyId: string }, id: string): Promise<Row> {
    const [r] = await tx
      .select()
      .from(crmConnections)
      .where(and(eq(crmConnections.id, id), eq(crmConnections.companyId, actor.companyId)));
    if (!r) throw this.notFound();
    return r;
  }

  private notFound() {
    return new AppException(ErrorCode.NOT_FOUND, 'Not found.');
  }
}
