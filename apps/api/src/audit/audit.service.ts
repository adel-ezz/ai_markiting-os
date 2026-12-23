import { Injectable } from '@nestjs/common';
import { and, desc, eq, lt } from 'drizzle-orm';
import type { Tx } from '../database/db.service.js';
import { auditEvents } from '../database/schema/index.js';
import type { RequestMeta } from '../common/http/request-meta.js';

export interface AuditEntry {
  action: string;
  companyId?: string | null;
  actorUserId?: string | null;
  targetType?: string;
  targetId?: string;
  outcome?: 'success' | 'failure';
  metadata?: Record<string, unknown>;
}

/**
 * Append-only audit trail. Always call inside the same transaction as the audited change so the
 * record and the change commit (or roll back) together. Never put secrets or passwords in metadata.
 */
@Injectable()
export class AuditService {
  async record(tx: Tx, entry: AuditEntry, meta: RequestMeta): Promise<void> {
    await tx.insert(auditEvents).values({
      action: entry.action,
      companyId: entry.companyId ?? null,
      actorUserId: entry.actorUserId ?? null,
      targetType: entry.targetType ?? null,
      targetId: entry.targetId ?? null,
      outcome: entry.outcome ?? 'success',
      metadata: entry.metadata ?? {},
      requestId: meta.requestId,
      ipAddress: meta.ip,
    });
  }

  /** Company-scoped listing (RLS restricts to the transaction's company). Keyset pagination. */
  async list(tx: Tx, companyId: string, limit: number, cursor?: number) {
    const rows = await tx
      .select()
      .from(auditEvents)
      .where(
        and(eq(auditEvents.companyId, companyId), cursor ? lt(auditEvents.id, cursor) : undefined),
      )
      .orderBy(desc(auditEvents.id))
      .limit(limit + 1);
    const page = rows.slice(0, limit);
    return { data: page, nextCursor: rows.length > limit ? String(page.at(-1)?.id) : null };
  }
}
