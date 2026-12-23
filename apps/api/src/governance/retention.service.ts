import { Injectable, Logger } from '@nestjs/common';
import { and, eq, inArray, isNull, lt, notInArray, or, sql } from 'drizzle-orm';
import {
  DELETED_COMPANY_AUDIT_DAYS,
  ErrorCode,
  RETENTION_BOUNDS,
  type PurgeResult,
  type RetentionUpdate,
  type RetentionView,
} from '@amos/shared';
import { AppException } from '../common/errors/app.exception.js';
import type { RequestMeta } from '../common/http/request-meta.js';
import { Db } from '../database/db.service.js';
import {
  aiConversations,
  aiUsage,
  auditEvents,
  companies,
  knowledgeDocuments,
  notifications,
  retentionSettings,
  oauthCodes,
  oauthTokens,
  sessions,
  userTokens,
} from '../database/schema/index.js';
import { AuditService } from '../audit/audit.service.js';

type Actor = { companyId: string; userId: string; meta: RequestMeta };
const DAY = 86_400_000;
const ago = (days: number) => new Date(Date.now() - days * DAY);

const DEFAULTS: Omit<RetentionView, 'version' | 'lastPurgeAt'> = {
  auditDays: RETENTION_BOUNDS.auditDays.default,
  aiUsageDays: RETENTION_BOUNDS.aiUsageDays.default,
  conversationDays: RETENTION_BOUNDS.conversationDays.default,
  notificationDays: RETENTION_BOUNDS.notificationDays.default,
  knowledgeDays: RETENTION_BOUNDS.knowledgeDays.default,
};

/**
 * Data retention (PP-07). Settings are tenant data (RLS). Purging runs only through
 * `Db.maintenance` (role `amos_maintenance`), from the `retention:run` CLI or a scheduled task,
 * never from a request. Minimums: audit 1 year; AI usage 400 days (monthly budgets and invoices).
 */
@Injectable()
export class RetentionService {
  private readonly log = new Logger(RetentionService.name);

  constructor(
    private readonly db: Db,
    private readonly audit: AuditService,
  ) {}

  async get(actor: Omit<Actor, 'meta'>): Promise<RetentionView> {
    const [row] = await this.db.tx(actor, (tx) =>
      tx.select().from(retentionSettings).where(eq(retentionSettings.companyId, actor.companyId)),
    );
    return row
      ? {
          auditDays: row.auditDays,
          aiUsageDays: row.aiUsageDays,
          conversationDays: row.conversationDays,
          notificationDays: row.notificationDays,
          knowledgeDays: row.knowledgeDays,
          version: row.version,
          lastPurgeAt: row.lastPurgeAt?.toISOString() ?? null,
        }
      : { ...DEFAULTS, version: 0, lastPurgeAt: null };
  }

  /** Optimistic concurrency: `version` 0 creates the row; a stale version is a 409. */
  async update(actor: Actor, input: RetentionUpdate): Promise<RetentionView> {
    const { version, ...values } = input;
    await this.db.tx(actor, async (tx) => {
      const [current] = await tx
        .select({ version: retentionSettings.version })
        .from(retentionSettings)
        .where(eq(retentionSettings.companyId, actor.companyId))
        .for('update');
      if ((current?.version ?? 0) !== version)
        throw new AppException(ErrorCode.VERSION_CONFLICT, 'Settings changed; reload and retry.');
      if (current)
        await tx
          .update(retentionSettings)
          .set({ ...values, version: version + 1, updatedBy: actor.userId, updatedAt: new Date() })
          .where(eq(retentionSettings.companyId, actor.companyId));
      else
        await tx
          .insert(retentionSettings)
          .values({ companyId: actor.companyId, ...values, updatedBy: actor.userId });
      await this.audit.record(
        tx,
        {
          action: 'retention.update',
          companyId: actor.companyId,
          actorUserId: actor.userId,
          targetType: 'company',
          targetId: actor.companyId,
          metadata: { ...values },
        },
        actor.meta,
      );
    });
    return this.get(actor);
  }

  /** Deletes everything past its retention window, for every company. Idempotent. */
  async purge(): Promise<PurgeResult> {
    return this.db.maintenance(async (tx) => {
      const rows = await tx
        .select({ id: companies.id, s: retentionSettings })
        .from(companies)
        .leftJoin(retentionSettings, eq(retentionSettings.companyId, companies.id));
      const deleted: Record<string, number> = {};
      const add = (k: string, n: number) => {
        deleted[k] = (deleted[k] ?? 0) + n;
      };
      for (const { id, s } of rows) {
        const cfg = s ?? { ...DEFAULTS };
        add(
          'audit_events',
          await this.count(
            tx
              .delete(auditEvents)
              .where(
                and(eq(auditEvents.companyId, id), lt(auditEvents.createdAt, ago(cfg.auditDays))),
              ),
          ),
        );
        add(
          'ai_usage',
          await this.count(
            tx
              .delete(aiUsage)
              .where(and(eq(aiUsage.companyId, id), lt(aiUsage.createdAt, ago(cfg.aiUsageDays)))),
          ),
        );
        add(
          'ai_conversations',
          await this.count(
            tx
              .delete(aiConversations)
              .where(
                and(
                  eq(aiConversations.companyId, id),
                  lt(aiConversations.updatedAt, ago(cfg.conversationDays)),
                ),
              ),
          ),
        );
        add(
          'notifications',
          await this.count(
            tx
              .delete(notifications)
              .where(
                and(
                  eq(notifications.companyId, id),
                  lt(notifications.createdAt, ago(cfg.notificationDays)),
                ),
              ),
          ),
        );
        if (cfg.knowledgeDays !== null)
          add(
            'knowledge_documents',
            await this.count(
              tx
                .delete(knowledgeDocuments)
                .where(
                  and(
                    eq(knowledgeDocuments.companyId, id),
                    lt(knowledgeDocuments.updatedAt, ago(cfg.knowledgeDays)),
                  ),
                ),
            ),
          );
        if (s)
          await tx
            .update(retentionSettings)
            .set({ lastPurgeAt: new Date() })
            .where(eq(retentionSettings.companyId, id));
      }
      // Deleted companies: the trail is kept DELETED_COMPANY_AUDIT_DAYS after the deletion itself
      // (the platform-level `company.delete` record), then removed. Live companies are never hit.
      const liveIds = rows.map((r) => r.id);
      const deletedLongAgo = tx
        .select({ id: sql<string>`${auditEvents.targetId}::uuid` })
        .from(auditEvents)
        .where(
          and(
            isNull(auditEvents.companyId),
            eq(auditEvents.action, 'company.delete'),
            lt(auditEvents.createdAt, ago(DELETED_COMPANY_AUDIT_DAYS)),
          ),
        );
      add(
        'audit_events_deleted_companies',
        await this.count(
          tx
            .delete(auditEvents)
            .where(
              and(
                inArray(auditEvents.companyId, deletedLongAgo),
                liveIds.length ? notInArray(auditEvents.companyId, liveIds) : undefined,
              ),
            ),
        ),
      );
      // Platform audit events (logins etc.) follow the minimum audit window.
      add(
        'audit_events_platform',
        await this.count(
          tx
            .delete(auditEvents)
            .where(
              and(
                isNull(auditEvents.companyId),
                lt(auditEvents.createdAt, ago(RETENTION_BOUNDS.auditDays.default)),
              ),
            ),
        ),
      );
      add(
        'sessions',
        await this.count(
          tx
            .delete(sessions)
            .where(or(lt(sessions.expiresAt, ago(7)), lt(sessions.revokedAt, ago(7)))),
        ),
      );
      add(
        'user_tokens',
        await this.count(tx.delete(userTokens).where(lt(userTokens.expiresAt, ago(7)))),
      );
      add(
        'oauth_codes',
        await this.count(tx.delete(oauthCodes).where(lt(oauthCodes.expiresAt, ago(7)))),
      );
      add(
        'oauth_tokens',
        await this.count(
          tx
            .delete(oauthTokens)
            .where(or(lt(oauthTokens.expiresAt, ago(7)), lt(oauthTokens.revokedAt, ago(7)))),
        ),
      );
      this.log.log(`Retention purge: ${JSON.stringify(deleted)}`);
      return { companies: rows.length, deleted };
    });
  }

  /** Row count of a DELETE without materialising the rows. */
  private async count(q: PromiseLike<{ rowCount: number | null }>): Promise<number> {
    return (await q).rowCount ?? 0;
  }
}
