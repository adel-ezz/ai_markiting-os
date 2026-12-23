import { Injectable } from '@nestjs/common';
import { and, desc, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import {
  ErrorCode,
  ROLE_PERMISSIONS,
  type NotificationKind,
  type NotificationView,
  type Permission,
} from '@amos/shared';
import { AppException } from '../common/errors/app.exception.js';
import { Db, type Tx } from '../database/db.service.js';
import { memberships, notifications } from '../database/schema/index.js';

type Params = Record<string, string | number | boolean>;
type Reader = { companyId: string; userId: string };

/**
 * In-app notifications (ADR-0022). Producers call `toPermission` / `toUsers` inside their own
 * transaction, so a notification exists exactly when the event committed. Params never carry
 * personal data: they are rendered from localized templates in the UI.
 */
@Injectable()
export class NotificationsService {
  constructor(private readonly db: Db) {}

  /** Notifies every member of the company whose role grants `permission` (except `exceptUserId`). */
  async toPermission(
    tx: Tx,
    companyId: string,
    permission: Permission,
    n: { kind: NotificationKind; params?: Params; link: string; exceptUserId?: string | null },
  ): Promise<void> {
    const roles = (Object.keys(ROLE_PERMISSIONS) as (keyof typeof ROLE_PERMISSIONS)[]).filter((r) =>
      ROLE_PERMISSIONS[r].includes(permission),
    );
    const members = await tx
      .select({ userId: memberships.userId })
      .from(memberships)
      .where(
        and(
          eq(memberships.companyId, companyId),
          inArray(memberships.role, roles),
          n.exceptUserId ? ne(memberships.userId, n.exceptUserId) : undefined,
        ),
      );
    await this.toUsers(
      tx,
      companyId,
      members.map((m) => m.userId),
      n,
    );
  }

  async toUsers(
    tx: Tx,
    companyId: string,
    userIds: string[],
    n: { kind: NotificationKind; params?: Params; link: string },
  ): Promise<void> {
    const unique = [...new Set(userIds.filter(Boolean))];
    if (!unique.length) return;
    // No RETURNING: the producer usually cannot read other users' notifications (RLS).
    await tx.insert(notifications).values(
      unique.map((userId) => ({
        companyId,
        userId,
        kind: n.kind,
        params: n.params ?? {},
        link: n.link,
      })),
    );
  }

  async list(actor: Reader, unreadOnly: boolean): Promise<NotificationView[]> {
    const rows = await this.db.tx(actor, (tx) =>
      tx
        .select()
        .from(notifications)
        .where(
          and(
            eq(notifications.companyId, actor.companyId),
            eq(notifications.userId, actor.userId),
            unreadOnly ? isNull(notifications.readAt) : undefined,
          ),
        )
        .orderBy(desc(notifications.createdAt))
        .limit(50),
    );
    return rows.map((r) => ({
      id: r.id,
      kind: r.kind as NotificationKind,
      params: r.params,
      link: r.link,
      readAt: r.readAt?.toISOString() ?? null,
      createdAt: r.createdAt.toISOString(),
    }));
  }

  async unreadCount(actor: Reader): Promise<number> {
    const [r] = await this.db.tx(actor, (tx) =>
      tx
        .select({ n: sql<string>`count(*)` })
        .from(notifications)
        .where(
          and(
            eq(notifications.companyId, actor.companyId),
            eq(notifications.userId, actor.userId),
            isNull(notifications.readAt),
          ),
        ),
    );
    return Number(r?.n ?? 0);
  }

  /** `id` is a notification uuid, or `'all'` for every unread notification. */
  async markRead(actor: Reader, id: string): Promise<void> {
    await this.db.tx(actor, async (tx) => {
      const done = await tx
        .update(notifications)
        .set({ readAt: new Date() })
        .where(
          and(
            eq(notifications.companyId, actor.companyId),
            eq(notifications.userId, actor.userId),
            isNull(notifications.readAt),
            id === 'all' ? undefined : eq(notifications.id, id),
          ),
        )
        .returning({ id: notifications.id });
      if (id !== 'all' && !done.length) {
        const [exists] = await tx
          .select({ id: notifications.id })
          .from(notifications)
          .where(and(eq(notifications.id, id), eq(notifications.userId, actor.userId)))
          .limit(1);
        if (!exists) throw new AppException(ErrorCode.NOT_FOUND, 'Notification not found.');
      }
    });
  }
}
