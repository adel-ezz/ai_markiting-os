import { NotificationsService } from '../notifications/notifications.service.js';
import { Injectable } from '@nestjs/common';
import { and, eq, inArray, ne, sql } from 'drizzle-orm';
import {
  COMMITTED_STATUSES,
  ErrorCode,
  Permission,
  toMicros,
  type SpendControlsInput,
  type SpendControlsView,
} from '@amos/shared';
import { AppException } from '../common/errors/app.exception.js';
import type { RequestMeta } from '../common/http/request-meta.js';
import { AuditService } from '../audit/audit.service.js';
import { Db, type Tx } from '../database/db.service.js';
import { campaigns, spendControls } from '../database/schema/index.js';
import type { SpendCheck, SpendGuard } from '../integrations/spend-guard.js';

type ControlsRow = typeof spendControls.$inferSelect;
export interface SpendActor {
  companyId: string;
  userId: string;
  meta: RequestMeta;
}

const money = (micros: number, currency: string) =>
  `${(micros / 1_000_000).toFixed(2)} ${currency}`;

/**
 * Financial controls (ADR-0018). Every spend-relevant decision takes the company's
 * `spend_controls` row lock (SELECT … FOR UPDATE), so concurrent launches, budget changes and the
 * emergency stop are serialised and limits cannot be overrun by racing requests. A company without
 * configured controls cannot spend at all (fail closed).
 */
@Injectable()
export class SpendControlsService implements SpendGuard {
  private readonly stopHandlers: ((actor: SpendActor) => Promise<void>)[] = [];

  constructor(
    private readonly db: Db,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
  ) {}

  /** Campaign management registers what an emergency stop must halt. */
  onEmergencyStop(handler: (actor: SpendActor) => Promise<void>): void {
    this.stopHandlers.push(handler);
  }

  async view(actor: { companyId: string; userId: string }): Promise<SpendControlsView> {
    return this.db.tx(actor, async (tx) => {
      const [row] = await tx
        .select()
        .from(spendControls)
        .where(eq(spendControls.companyId, actor.companyId));
      const committedMicros = await this.committed(tx, actor.companyId);
      return {
        configured: !!row,
        currency: row?.currency ?? 'USD',
        committedBudgetLimitMicros: row?.committedBudgetLimitMicros ?? 0,
        maxDailyBudgetMicros: row?.maxDailyBudgetMicros ?? 0,
        requireSeparateApprover: row?.requireSeparateApprover ?? false,
        committedMicros,
        emergencyStop: row?.emergencyStop ?? false,
        emergencyReason: row?.emergencyReason ?? '',
        emergencyAt: row?.emergencyAt?.toISOString() ?? null,
        version: row?.version ?? 0,
      };
    });
  }

  async update(actor: SpendActor, input: SpendControlsInput): Promise<SpendControlsView> {
    await this.db.tx(actor, async (tx) => {
      const values = {
        currency: input.currency,
        committedBudgetLimitMicros: toMicros(input.committedBudgetLimit),
        maxDailyBudgetMicros: toMicros(input.maxDailyBudget),
        requireSeparateApprover: input.requireSeparateApprover,
        updatedBy: actor.userId,
      };
      const done =
        input.version === 0
          ? await tx
              .insert(spendControls)
              .values({ companyId: actor.companyId, ...values })
              .onConflictDoNothing()
              .returning({ v: spendControls.version })
          : await tx
              .update(spendControls)
              .set({ ...values, version: sql`${spendControls.version} + 1`, updatedAt: sql`now()` })
              .where(
                and(
                  eq(spendControls.companyId, actor.companyId),
                  eq(spendControls.version, input.version),
                ),
              )
              .returning({ v: spendControls.version });
      if (done.length === 0)
        throw new AppException(ErrorCode.VERSION_CONFLICT, 'Spend controls changed; reload.');
      await this.audit.record(
        tx,
        {
          action: 'spend_controls.update',
          companyId: actor.companyId,
          actorUserId: actor.userId,
          targetType: 'spend_controls',
          targetId: actor.companyId,
          metadata: {
            currency: input.currency,
            committedBudgetLimit: input.committedBudgetLimit,
            maxDailyBudget: input.maxDailyBudget,
            requireSeparateApprover: input.requireSeparateApprover,
          },
        },
        actor.meta,
      );
    });
    return this.view(actor);
  }

  async setEmergencyStop(actor: SpendActor, on: boolean, reason = ''): Promise<SpendControlsView> {
    await this.db.tx(actor, async (tx) => {
      const row = await this.lock(tx, actor.companyId, false);
      if (!row) {
        if (!on) return;
        // A stop must always be possible, even before limits are configured.
        await tx.insert(spendControls).values({
          companyId: actor.companyId,
          currency: 'USD',
          committedBudgetLimitMicros: 0,
          maxDailyBudgetMicros: 0,
          emergencyStop: true,
          emergencyReason: reason,
          emergencyAt: new Date(),
          emergencyBy: actor.userId,
          updatedBy: actor.userId,
        });
      } else {
        await tx
          .update(spendControls)
          .set({
            emergencyStop: on,
            emergencyReason: on ? reason : '',
            emergencyAt: on ? new Date() : null,
            emergencyBy: on ? actor.userId : null,
            version: sql`${spendControls.version} + 1`,
            updatedBy: actor.userId,
            updatedAt: sql`now()`,
          })
          .where(eq(spendControls.companyId, actor.companyId));
      }
      await this.audit.record(
        tx,
        {
          action: on ? 'spend.emergency_stop' : 'spend.emergency_stop_cleared',
          companyId: actor.companyId,
          actorUserId: actor.userId,
          targetType: 'spend_controls',
          targetId: actor.companyId,
          metadata: on ? { reason } : {},
        },
        actor.meta,
      );
      if (on)
        await this.notifications.toPermission(tx, actor.companyId, Permission.CAMPAIGNS_READ, {
          kind: 'emergency_stop',
          link: 'campaigns',
          exceptUserId: actor.userId,
        });
    });
    // Halting runs after the flag is committed: from now on every launch/resume/budget path
    // re-checks the flag under the same lock and refuses.
    if (on) for (const h of this.stopHandlers) await h(actor);
    return this.view(actor);
  }

  private async lock(tx: Tx, companyId: string, required = true): Promise<ControlsRow | null> {
    const [row] = await tx
      .select()
      .from(spendControls)
      .where(eq(spendControls.companyId, companyId))
      .for('update');
    if (!row && required)
      throw new AppException(
        ErrorCode.SPEND_LIMIT_EXCEEDED,
        'Spend limits are not configured for this company.',
      );
    return row ?? null;
  }

  async committed(tx: Tx, companyId: string, excludeCampaignId?: string): Promise<number> {
    const [r] = await tx
      .select({ total: sql<string>`coalesce(sum(${campaigns.totalBudgetMicros}), 0)` })
      .from(campaigns)
      .where(
        and(
          eq(campaigns.companyId, companyId),
          inArray(campaigns.status, [...COMMITTED_STATUSES]),
          excludeCampaignId ? ne(campaigns.id, excludeCampaignId) : undefined,
        ),
      );
    return Number(r?.total ?? 0);
  }

  /** Validates a spend check against locked controls. Must run inside `tx`. */
  async check(tx: Tx, companyId: string, c: SpendCheck): Promise<ControlsRow> {
    const row = await this.lock(tx, companyId);
    if (!row) throw new Error('unreachable');
    if (row.emergencyStop)
      throw new AppException(
        ErrorCode.EMERGENCY_STOP_ACTIVE,
        'The emergency stop is active. No spend can start until it is cleared.',
      );
    if (c.kind === 'resume') return row;
    if (c.currency !== row.currency)
      throw new AppException(
        ErrorCode.SPEND_LIMIT_EXCEEDED,
        `Spend limits are set in ${row.currency}; this account uses ${c.currency}.`,
      );
    if (c.dailyMicros > row.maxDailyBudgetMicros)
      throw new AppException(
        ErrorCode.SPEND_LIMIT_EXCEEDED,
        `Daily budget exceeds the limit of ${money(row.maxDailyBudgetMicros, row.currency)}.`,
      );
    if (c.kind === 'commit') {
      const others = await this.committed(tx, companyId, c.campaignId);
      if (others + c.totalMicros > row.committedBudgetLimitMicros)
        throw new AppException(
          ErrorCode.SPEND_LIMIT_EXCEEDED,
          `Committed budgets would reach ${money(others + c.totalMicros, row.currency)}; the limit is ${money(row.committedBudgetLimitMicros, row.currency)}.`,
        );
    }
    return row;
  }

  /** SpendGuard: run `fn` (e.g. a platform call) only if the check passes, holding the lock. */
  async guarded<T>(
    actor: { companyId: string; userId: string },
    c: SpendCheck,
    fn: (tx: Tx) => Promise<T>,
  ): Promise<T> {
    return this.db.tx(actor, async (tx) => {
      await this.check(tx, actor.companyId, c);
      return fn(tx);
    });
  }

  async requireSeparateApprover(companyId: string, userId: string): Promise<boolean> {
    const [row] = await this.db.tx({ companyId, userId }, (tx) =>
      tx
        .select({ v: spendControls.requireSeparateApprover })
        .from(spendControls)
        .where(eq(spendControls.companyId, companyId)),
    );
    return row?.v ?? false;
  }
}
