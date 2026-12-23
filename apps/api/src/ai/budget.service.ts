import { Injectable } from '@nestjs/common';
import { and, eq, gt, gte, sql } from 'drizzle-orm';
import { ErrorCode, type AiSettings, type updateAiSettingsSchema } from '@amos/shared';
import type { z } from 'zod';
import { AppException } from '../common/errors/app.exception.js';
import type { RequestMeta } from '../common/http/request-meta.js';
import { Db } from '../database/db.service.js';
import {
  aiBudgetReservations,
  aiUsage,
  companies,
  companyAiSettings,
  secrets,
} from '../database/schema/index.js';
import type { Tx } from '../database/db.service.js';
import { AuditService } from '../audit/audit.service.js';
import { ProviderRegistry } from './providers/provider-registry.js';
import { LicenseService } from '../licensing/license.service.js';

export interface Actor {
  companyId: string;
  userId: string;
}

export interface MonthUsage {
  tokens: number;
  costMicros: number;
  requests: number;
}

const DEFAULTS: Omit<AiSettings, 'autonomyLevel'> = {
  enabled: true,
  provider: 'mock',
  model: 'mock-small',
  monthlyTokenLimit: 200_000,
  monthlyCostLimitMicros: 5_000_000,
  perRequestMaxTokens: 1_024,
  redactPii: true,
  credentialSecretId: null,
};

const monthStart = sql`date_trunc('month', now())`;

/** AI settings, kill switch, token/cost metering and budget enforcement per company. */
@Injectable()
export class BudgetService {
  constructor(
    private readonly db: Db,
    private readonly audit: AuditService,
    private readonly providers: ProviderRegistry,
    private readonly license: LicenseService,
  ) {}

  getSettings(actor: Actor): Promise<AiSettings> {
    return this.db.tx({ companyId: actor.companyId, userId: actor.userId }, async (tx) => {
      const [row] = await tx
        .select()
        .from(companyAiSettings)
        .where(eq(companyAiSettings.companyId, actor.companyId));
      const [company] = await tx
        .select({ autonomyLevel: companies.autonomyLevel })
        .from(companies)
        .where(eq(companies.id, actor.companyId));
      const base = row
        ? {
            enabled: row.enabled,
            provider: row.provider,
            model: row.model,
            monthlyTokenLimit: row.monthlyTokenLimit,
            monthlyCostLimitMicros: row.monthlyCostLimitMicros,
            perRequestMaxTokens: row.perRequestMaxTokens,
            redactPii: row.redactPii,
            credentialSecretId: row.credentialSecretId,
          }
        : DEFAULTS;
      return {
        ...base,
        autonomyLevel: (company?.autonomyLevel ?? 0) as AiSettings['autonomyLevel'],
      };
    });
  }

  async updateSettings(
    actor: Actor,
    patch: z.infer<typeof updateAiSettingsSchema>,
    meta: RequestMeta,
  ): Promise<AiSettings> {
    const current = await this.getSettings(actor);
    const merged: AiSettings = {
      ...current,
      ...Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)),
    };
    const { provider } = this.providers.resolve(merged.provider, merged.model); // validates
    if (provider.requiresCredential && !this.license.hasFeature('real_ai_providers'))
      throw new AppException(
        ErrorCode.LICENSE_LIMIT_REACHED,
        'Your license does not include real AI providers. The mock provider stays available.',
      );
    const { autonomyLevel, ...settings } = merged;
    await this.db.tx({ companyId: actor.companyId, userId: actor.userId }, async (tx) => {
      if (provider.requiresCredential) {
        // The key must be this company's own secret, stored for this provider (RLS-scoped read).
        const [secret] = settings.credentialSecretId
          ? await tx
              .select({ provider: secrets.provider })
              .from(secrets)
              .where(
                and(
                  eq(secrets.companyId, actor.companyId),
                  eq(secrets.id, settings.credentialSecretId),
                ),
              )
          : [];
        if (secret?.provider !== provider.id) {
          throw new AppException(
            ErrorCode.VALIDATION_FAILED,
            `Select a stored "${provider.id}" API credential for this provider.`,
          );
        }
      }
      await tx
        .insert(companyAiSettings)
        .values({ companyId: actor.companyId, ...settings })
        .onConflictDoUpdate({
          target: companyAiSettings.companyId,
          set: { ...settings, updatedAt: new Date() },
        });
      if (patch.autonomyLevel !== undefined)
        await tx
          .update(companies)
          .set({ autonomyLevel, updatedAt: new Date() })
          .where(eq(companies.id, actor.companyId));
      await this.audit.record(
        tx,
        {
          action: 'ai.settings.update',
          companyId: actor.companyId,
          actorUserId: actor.userId,
          targetType: 'company',
          targetId: actor.companyId,
          metadata: { changed: patch },
        },
        meta,
      );
    });
    return merged;
  }

  monthUsage(actor: Actor): Promise<MonthUsage> {
    return this.db.tx({ companyId: actor.companyId, userId: actor.userId }, async (tx) => {
      const [row] = await tx
        .select({
          tokens: sql<string>`coalesce(sum(${aiUsage.inputTokens} + ${aiUsage.outputTokens}), 0)`,
          costMicros: sql<string>`coalesce(sum(${aiUsage.costMicros}), 0)`,
          requests: sql<string>`count(*)`,
        })
        .from(aiUsage)
        .where(and(eq(aiUsage.companyId, actor.companyId), gte(aiUsage.createdAt, monthStart)));
      return {
        tokens: Number(row?.tokens ?? 0),
        costMicros: Number(row?.costMicros ?? 0),
        requests: Number(row?.requests ?? 0),
      };
    });
  }

  /**
   * Atomically checks the kill switch and monthly limits and reserves the worst-case usage of one
   * model call. A per-company transaction-scoped advisory lock serialises concurrent reservations,
   * so parallel requests can never jointly exceed the budget. Returns the reservation id, which must
   * be passed to `settle` (success) or `release` (failure). Stale reservations expire after 10 min.
   */
  async reserve(
    actor: Actor,
    settings: AiSettings,
    estimate: { tokens: number; costMicros: number },
  ): Promise<string> {
    if (!settings.enabled)
      throw new AppException(ErrorCode.AI_DISABLED, 'AI features are disabled for this company.');
    return this.db.tx({ companyId: actor.companyId, userId: actor.userId }, async (tx) => {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtextextended(${'ai_budget:' + actor.companyId}, 0))`,
      );
      const used = await this.committedAndReserved(tx, actor.companyId);
      if (
        used.tokens + estimate.tokens > settings.monthlyTokenLimit ||
        used.costMicros + estimate.costMicros > settings.monthlyCostLimitMicros
      ) {
        throw new AppException(
          ErrorCode.AI_BUDGET_EXCEEDED,
          'The monthly AI budget for this company would be exceeded.',
        );
      }
      const [row] = await tx
        .insert(aiBudgetReservations)
        .values({
          companyId: actor.companyId,
          tokens: estimate.tokens,
          costMicros: estimate.costMicros,
          expiresAt: sql`now() + interval '10 minutes'`,
        })
        .returning({ id: aiBudgetReservations.id });
      return row?.id ?? '';
    });
  }

  /** Replaces a reservation with the actual usage row in one transaction. */
  async settle(
    actor: Actor,
    reservationId: string,
    entry: {
      provider: string;
      model: string;
      feature: string;
      inputTokens: number;
      outputTokens: number;
      costMicros: number;
      requestId: string;
    },
  ): Promise<void> {
    await this.db.tx({ companyId: actor.companyId, userId: actor.userId }, async (tx) => {
      await tx
        .insert(aiUsage)
        .values({ companyId: actor.companyId, userId: actor.userId, ...entry });
      await tx.delete(aiBudgetReservations).where(eq(aiBudgetReservations.id, reservationId));
    });
  }

  /** Drops a reservation whose model call failed (no usage was incurred). */
  async release(actor: Actor, reservationId: string): Promise<void> {
    await this.db.tx({ companyId: actor.companyId, userId: actor.userId }, (tx) =>
      tx.delete(aiBudgetReservations).where(eq(aiBudgetReservations.id, reservationId)),
    );
  }

  private async committedAndReserved(
    tx: Tx,
    companyId: string,
  ): Promise<{ tokens: number; costMicros: number }> {
    const [used] = await tx
      .select({
        tokens: sql<string>`coalesce(sum(${aiUsage.inputTokens} + ${aiUsage.outputTokens}), 0)`,
        costMicros: sql<string>`coalesce(sum(${aiUsage.costMicros}), 0)`,
      })
      .from(aiUsage)
      .where(and(eq(aiUsage.companyId, companyId), gte(aiUsage.createdAt, monthStart)));
    const [held] = await tx
      .select({
        tokens: sql<string>`coalesce(sum(${aiBudgetReservations.tokens}), 0)`,
        costMicros: sql<string>`coalesce(sum(${aiBudgetReservations.costMicros}), 0)`,
      })
      .from(aiBudgetReservations)
      .where(
        and(
          eq(aiBudgetReservations.companyId, companyId),
          gt(aiBudgetReservations.expiresAt, sql`now()`),
        ),
      );
    return {
      tokens: Number(used?.tokens ?? 0) + Number(held?.tokens ?? 0),
      costMicros: Number(used?.costMicros ?? 0) + Number(held?.costMicros ?? 0),
    };
  }
}
