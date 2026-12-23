import { Injectable } from '@nestjs/common';
import { and, desc, eq, gte, inArray, isNull, lt, sql } from 'drizzle-orm';
import { ErrorCode, type AuditEventView, type SecurityAlert } from '@amos/shared';
import { AppException } from '../common/errors/app.exception.js';
import type { RequestMeta } from '../common/http/request-meta.js';
import { Db, type Tx } from '../database/db.service.js';
import { auditEvents, users } from '../database/schema/index.js';
import { AuditService } from '../audit/audit.service.js';
import { enforcePrivilegedMfa, requireEmailVerification, type Env } from '../config/env.js';
import type { AuthContext } from '../auth/auth.context.js';

type Row = typeof auditEvents.$inferSelect;
export const toAuditView = (r: Row): AuditEventView => ({
  id: r.id,
  companyId: r.companyId,
  actorUserId: r.actorUserId,
  action: r.action,
  targetType: r.targetType,
  targetId: r.targetId,
  outcome: r.outcome,
  metadata: r.metadata,
  ipAddress: r.ipAddress,
  createdAt: r.createdAt.toISOString(),
});

/** Platform administration (PP-06, PP-08). Every entry point requires a verified, MFA-protected admin. */
@Injectable()
export class AdminService {
  constructor(
    private readonly db: Db,
    private readonly audit: AuditService,
  ) {}

  static assertAdmin(env: Env, auth: AuthContext): void {
    if (!auth.isPlatformAdmin)
      throw new AppException(ErrorCode.FORBIDDEN, 'Platform administrators only.');
    if (requireEmailVerification(env) && !auth.emailVerified)
      throw new AppException(ErrorCode.EMAIL_NOT_VERIFIED, 'Confirm your email address first.');
    if (enforcePrivilegedMfa(env) && !auth.mfaEnabled)
      throw new AppException(ErrorCode.MFA_REQUIRED, 'Platform administrators must use MFA.');
  }

  /** Platform-level events (logins, admin actions, company deletions). Keyset pagination. */
  async platformAudit(q: {
    limit: number;
    cursor?: number | undefined;
    action?: string | undefined;
  }) {
    const rows = await this.platformTx((tx) =>
      tx
        .select()
        .from(auditEvents)
        .where(
          and(
            isNull(auditEvents.companyId),
            q.cursor ? lt(auditEvents.id, q.cursor) : undefined,
            q.action ? eq(auditEvents.action, q.action) : undefined,
          ),
        )
        .orderBy(desc(auditEvents.id))
        .limit(q.limit + 1),
    );
    const page = rows.slice(0, q.limit);
    return {
      data: page.map(toAuditView),
      nextCursor: rows.length > q.limit ? String(page.at(-1)?.id) : null,
    };
  }

  /** Suspicious activity in the window, derived from the audit trail. */
  async alerts(hours: number): Promise<SecurityAlert[]> {
    const since = new Date(Date.now() - hours * 3_600_000);
    const grouped = (actions: string[], reason?: string) =>
      this.platformTx((tx) =>
        tx
          .select({
            subject: auditEvents.targetId,
            count: sql<number>`count(*)::int`,
            lastAt: sql<Date>`max(${auditEvents.createdAt})`,
          })
          .from(auditEvents)
          .where(
            and(
              isNull(auditEvents.companyId),
              inArray(auditEvents.action, actions),
              gte(auditEvents.createdAt, since),
              eq(
                auditEvents.outcome,
                actions[0] === 'platform_admin.access' ? 'success' : 'failure',
              ),
              reason ? sql`${auditEvents.metadata}->>'reason' = ${reason}` : undefined,
            ),
          )
          .groupBy(auditEvents.targetId),
      );
    const out: SecurityAlert[] = [];
    const push = (
      kind: SecurityAlert['kind'],
      rows: Awaited<ReturnType<typeof grouped>>,
      min: number,
    ) => {
      for (const r of rows)
        if (r.count >= min)
          out.push({
            kind,
            count: r.count,
            subject: r.subject,
            lastAt: new Date(r.lastAt).toISOString(),
          });
    };
    push('account_locked', await grouped(['auth.login'], 'locked'), 1);
    push('mfa_failures', await grouped(['auth.mfa_verify']), 3);
    push('login_failures', await grouped(['auth.login'], 'bad_password'), 5);
    push('admin_cross_tenant_access', await grouped(['platform_admin.access']), 1);
    return out.sort((a, b) => b.lastAt.localeCompare(a.lastAt));
  }

  /** PP-08: clears a lockout (the user can also always reset their password). */
  async unlock(actor: AuthContext, email: string, meta: RequestMeta): Promise<void> {
    await this.db.tx({ userId: actor.userId }, async (tx) => {
      const done = await tx
        .update(users)
        .set({ lockedUntil: null, failedLoginCount: 0 })
        .where(eq(users.email, email))
        .returning({ id: users.id });
      if (!done[0]) throw new AppException(ErrorCode.NOT_FOUND, 'No user with this email exists.');
      await this.audit.record(
        tx,
        {
          action: 'platform_admin.unlock',
          actorUserId: actor.userId,
          targetType: 'user',
          targetId: done[0].id,
        },
        meta,
      );
    });
  }

  private platformTx<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    return this.db.tx({}, async (tx) => {
      await tx.execute(sql`SELECT set_config('app.platform_admin', 'on', true)`);
      return fn(tx);
    });
  }
}
