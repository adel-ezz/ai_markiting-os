import { NotificationsService } from '../notifications/notifications.service.js';
import { Injectable } from '@nestjs/common';
import { and, desc, eq, gt, inArray, lte, ne, or, sql } from 'drizzle-orm';
import { ErrorCode, Permission } from '@amos/shared';
import { AppException } from '../common/errors/app.exception.js';
import type { RequestMeta } from '../common/http/request-meta.js';
import { Db } from '../database/db.service.js';
import { approvals } from '../database/schema/index.js';
import { AuditService } from '../audit/audit.service.js';

/** Platform changes that target one campaign, ad set or ad (see assertNoConflict). */
const ENTITY_CHANGE_ACTIONS: readonly string[] = [
  'ads_set_campaign_status',
  'ads_set_daily_budget',
];

const APPROVAL_TTL_MS = 7 * 86_400_000;

export type ApprovalRow = typeof approvals.$inferSelect;
type Status = ApprovalRow['status'];

interface Actor {
  companyId: string;
  userId: string;
  meta: RequestMeta;
}

/**
 * Generic human-approval queue (AI tool calls now; ad spend in Phase 08). A pending request is
 * claimed atomically so it can be decided exactly once.
 */
@Injectable()
export class ApprovalsService {
  constructor(
    private readonly db: Db,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
  ) {}

  /** Pending, unexpired approvals of the company. */
  async pendingCount(actor: { companyId: string; userId: string }): Promise<number> {
    const rows = await this.db.tx(actor, (tx) =>
      tx
        .select({ id: approvals.id })
        .from(approvals)
        .where(
          and(
            eq(approvals.companyId, actor.companyId),
            eq(approvals.status, 'pending'),
            gt(approvals.expiresAt, new Date()),
          ),
        )
        .limit(1000),
    );
    return rows.length;
  }

  /** Current status of approvals by id (RLS-scoped to the company). */
  async statuses(
    actor: { companyId: string; userId: string },
    ids: string[],
  ): Promise<Map<string, string>> {
    if (ids.length === 0) return new Map();
    const rows = await this.db.tx(actor, (tx) =>
      tx
        .select({ id: approvals.id, status: approvals.status })
        .from(approvals)
        .where(and(eq(approvals.companyId, actor.companyId), inArray(approvals.id, ids))),
    );
    return new Map(rows.map((r) => [r.id, r.status]));
  }

  async request(
    actor: Actor,
    input: {
      actionType: string;
      payload: Record<string, unknown>;
      reason: string;
      requireSeparateApprover?: boolean;
    },
  ): Promise<string> {
    return this.db.tx({ companyId: actor.companyId, userId: actor.userId }, async (tx) => {
      await this.assertNoConflict(tx, actor.companyId, input.actionType, input.payload);
      const [row] = await tx
        .insert(approvals)
        .values({
          companyId: actor.companyId,
          requestedBy: actor.userId,
          actionType: input.actionType,
          payload: input.payload,
          reason: input.reason.slice(0, 500),
          requireSeparateApprover: input.requireSeparateApprover ?? false,
          expiresAt: new Date(Date.now() + APPROVAL_TTL_MS),
        })
        .returning({ id: approvals.id });
      if (!row) throw new Error('approval insert returned no row');
      await this.audit.record(
        tx,
        {
          action: 'approval.request',
          companyId: actor.companyId,
          actorUserId: actor.userId,
          targetType: 'approval',
          targetId: row.id,
          metadata: { actionType: input.actionType },
        },
        actor.meta,
      );
      await this.notifications.toPermission(tx, actor.companyId, Permission.APPROVALS_DECIDE, {
        kind: 'approval_requested',
        params: { actionType: input.actionType },
        link: 'approvals',
        exceptUserId: actor.userId,
      });
      return row.id;
    });
  }

  /**
   * Duplicate and conflicting change prevention: at most one open (pending or approved, not yet
   * executed) status change and one open budget change per campaign, ad set or ad. A second request for the same entity — from a
   * person, a recommendation, the autonomy policy, a rollback or the AI — is refused until the
   * first is decided and run. A transaction-scoped advisory lock serialises concurrent requests.
   */
  private async assertNoConflict(
    tx: Parameters<Parameters<Db['tx']>[1]>[0],
    companyId: string,
    actionType: string,
    payload: Record<string, unknown>,
  ) {
    if (!ENTITY_CHANGE_ACTIONS.includes(actionType)) return;
    const { connectionId, campaignId } = payload;
    if (typeof connectionId !== 'string' || typeof campaignId !== 'string') return;
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`${companyId}:${actionType}:${connectionId}:${campaignId}`}, 22))`,
    );
    const [open] = await tx
      .select({ id: approvals.id })
      .from(approvals)
      .where(
        and(
          eq(approvals.companyId, companyId),
          eq(approvals.actionType, actionType),
          inArray(approvals.status, ['pending', 'approved']),
          gt(approvals.expiresAt, new Date()),
          sql`${approvals.payload}->>'connectionId' = ${connectionId}`,
          sql`${approvals.payload}->>'campaignId' = ${campaignId}`,
        ),
      )
      .limit(1);
    if (open)
      throw new AppException(
        ErrorCode.CONFLICT,
        `Another change to this campaign or ad is already waiting for approval (${open.id}).`,
      );
  }

  list(actor: Omit<Actor, 'meta'>, status?: Status) {
    return this.db.tx({ companyId: actor.companyId, userId: actor.userId }, (tx) =>
      tx
        .select()
        .from(approvals)
        .where(
          and(
            eq(approvals.companyId, actor.companyId),
            status ? eq(approvals.status, status) : undefined,
          ),
        )
        .orderBy(desc(approvals.createdAt))
        .limit(100),
    );
  }

  /** Atomically moves a pending, unexpired approval to approved/rejected. */
  async claim(
    actor: Actor,
    approvalId: string,
    decision: 'approved' | 'rejected',
    note?: string,
  ): Promise<ApprovalRow> {
    const now = new Date();
    const claimed = await this.db.tx(
      { companyId: actor.companyId, userId: actor.userId },
      async (tx) => {
        const [row] = await tx
          .update(approvals)
          .set({
            status: decision,
            decidedBy: actor.userId,
            decidedAt: now,
            decisionNote: note ?? null,
          })
          .where(
            and(
              eq(approvals.id, approvalId),
              eq(approvals.companyId, actor.companyId),
              eq(approvals.status, 'pending'),
              gt(approvals.expiresAt, now),
              // Four-eyes rule: the requester may reject (withdraw) but never approve.
              decision === 'approved'
                ? or(
                    eq(approvals.requireSeparateApprover, false),
                    ne(approvals.requestedBy, actor.userId),
                  )
                : undefined,
            ),
          )
          .returning();
        if (!row) {
          if (decision === 'approved') {
            const [own] = await tx
              .select({ id: approvals.id })
              .from(approvals)
              .where(
                and(
                  eq(approvals.id, approvalId),
                  eq(approvals.status, 'pending'),
                  eq(approvals.requireSeparateApprover, true),
                  eq(approvals.requestedBy, actor.userId),
                  gt(approvals.expiresAt, now),
                ),
              )
              .limit(1);
            if (own) return 'self' as const;
          }
          // Committed (not rolled back by the error below): lapsed approvals are marked expired.
          const lapsed = await tx
            .update(approvals)
            .set({ status: 'expired' })
            .where(
              and(
                eq(approvals.id, approvalId),
                eq(approvals.status, 'pending'),
                lte(approvals.expiresAt, now),
              ),
            )
            .returning({ id: approvals.id });
          if (lapsed.length > 0) {
            await this.audit.record(
              tx,
              {
                action: 'approval.expired',
                companyId: actor.companyId,
                actorUserId: actor.userId,
                targetType: 'approval',
                targetId: approvalId,
              },
              actor.meta,
            );
          }
          return null;
        }
        await this.audit.record(
          tx,
          {
            action: `approval.${decision}`,
            companyId: actor.companyId,
            actorUserId: actor.userId,
            targetType: 'approval',
            targetId: approvalId,
            metadata: { actionType: row.actionType, requestedBy: row.requestedBy },
          },
          actor.meta,
        );
        if (row.requestedBy && row.requestedBy !== actor.userId)
          await this.notifications.toUsers(tx, actor.companyId, [row.requestedBy], {
            kind: 'approval_decided',
            params: { actionType: row.actionType, decision },
            link: 'approvals',
          });
        return row;
      },
    );
    if (claimed === 'self') {
      throw new AppException(
        ErrorCode.SEPARATE_APPROVER_REQUIRED,
        'Another authorised person must approve a request you made.',
      );
    }
    if (!claimed) {
      throw new AppException(
        ErrorCode.APPROVAL_NOT_PENDING,
        'This approval is not pending (already decided, expired or not found).',
      );
    }
    return claimed;
  }

  async complete(
    actor: Actor,
    approvalId: string,
    status: 'executed' | 'failed',
    result: Record<string, unknown>,
  ): Promise<void> {
    await this.db.tx({ companyId: actor.companyId, userId: actor.userId }, async (tx) => {
      await tx
        .update(approvals)
        .set({ status, result })
        .where(and(eq(approvals.id, approvalId), eq(approvals.status, 'approved')));
      await this.audit.record(
        tx,
        {
          action: `approval.${status}`,
          companyId: actor.companyId,
          actorUserId: actor.userId,
          targetType: 'approval',
          targetId: approvalId,
        },
        actor.meta,
      );
    });
  }
}
