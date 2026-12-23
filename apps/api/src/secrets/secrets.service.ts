import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { and, asc, eq } from 'drizzle-orm';
import { ErrorCode, type CreateSecretRequest } from '@amos/shared';
import { AppException } from '../common/errors/app.exception.js';
import type { RequestMeta } from '../common/http/request-meta.js';
import { Db } from '../database/db.service.js';
import { secrets } from '../database/schema/index.js';
import { AuditService } from '../audit/audit.service.js';
import { SecretVault } from '../security/secret-vault.service.js';
import type { AuthContext, TenantContext } from '../auth/auth.context.js';

/** Metadata only — the API never returns secret values. */
const publicColumns = {
  id: secrets.id,
  provider: secrets.provider,
  label: secrets.label,
  hint: secrets.hint,
  keyVersion: secrets.keyVersion,
  createdAt: secrets.createdAt,
};

export function secretContext(companyId: string, secretId: string): string {
  return `amos:secret:v1:${companyId}:${secretId}`;
}

function hintFor(value: string): string {
  return value.length >= 16 ? `••••${value.slice(-4)}` : '••••';
}

@Injectable()
export class SecretsService {
  constructor(
    private readonly db: Db,
    private readonly vault: SecretVault,
    private readonly audit: AuditService,
  ) {}

  async create(
    tenant: TenantContext,
    auth: AuthContext,
    input: CreateSecretRequest,
    meta: RequestMeta,
  ) {
    const id = randomUUID();
    const sealed = this.vault.encrypt(input.value, secretContext(tenant.companyId, id));
    return this.db.tx({ companyId: tenant.companyId, userId: auth.userId }, async (tx) => {
      const [row] = await tx
        .insert(secrets)
        .values({
          id,
          companyId: tenant.companyId,
          provider: input.provider,
          label: input.label,
          hint: hintFor(input.value),
          createdBy: auth.userId,
          ...sealed,
        })
        .returning(publicColumns);
      await this.audit.record(
        tx,
        {
          action: 'secret.create',
          companyId: tenant.companyId,
          actorUserId: auth.userId,
          targetType: 'secret',
          targetId: id,
          metadata: { provider: input.provider },
        },
        meta,
      );
      return row;
    });
  }

  list(tenant: TenantContext, auth: AuthContext) {
    return this.db.tx({ companyId: tenant.companyId, userId: auth.userId }, (tx) =>
      tx
        .select(publicColumns)
        .from(secrets)
        .where(eq(secrets.companyId, tenant.companyId))
        .orderBy(asc(secrets.createdAt)),
    );
  }

  async delete(
    tenant: TenantContext,
    auth: AuthContext,
    secretId: string,
    meta: RequestMeta,
  ): Promise<void> {
    await this.db.tx({ companyId: tenant.companyId, userId: auth.userId }, async (tx) => {
      const deleted = await tx
        .delete(secrets)
        .where(and(eq(secrets.companyId, tenant.companyId), eq(secrets.id, secretId)))
        .returning({ id: secrets.id });
      if (!deleted.length) throw new AppException(ErrorCode.NOT_FOUND, 'Secret not found.');
      await this.audit.record(
        tx,
        {
          action: 'secret.delete',
          companyId: tenant.companyId,
          actorUserId: auth.userId,
          targetType: 'secret',
          targetId: secretId,
        },
        meta,
      );
    });
  }

  /**
   * Server-internal decryption for integration adapters (Phase 02+). Never exposed over HTTP.
   * Every use is audited.
   */
  async reveal(
    companyId: string,
    secretId: string,
    purpose: string,
    meta: RequestMeta,
    actorUserId?: string,
    /** When set, the secret must have been stored for this provider (prevents key cross-use). */
    expectedProvider?: string,
  ): Promise<string> {
    return this.db.tx({ companyId, userId: actorUserId }, async (tx) => {
      const [row] = await tx
        .select()
        .from(secrets)
        .where(and(eq(secrets.companyId, companyId), eq(secrets.id, secretId)))
        .limit(1);
      if (!row) throw new AppException(ErrorCode.NOT_FOUND, 'Secret not found.');
      if (expectedProvider && row.provider !== expectedProvider)
        throw new AppException(
          ErrorCode.VALIDATION_FAILED,
          `The selected credential is stored for "${row.provider}", not "${expectedProvider}".`,
        );
      await this.audit.record(
        tx,
        {
          action: 'secret.use',
          companyId,
          actorUserId: actorUserId ?? null,
          targetType: 'secret',
          targetId: secretId,
          metadata: { purpose },
        },
        meta,
      );
      return this.vault.decrypt(row, secretContext(companyId, secretId));
    });
  }

  /** Non-secret metadata of one secret (provider label), or null when it does not exist. */
  async describe(
    companyId: string,
    userId: string,
    secretId: string,
  ): Promise<{ provider: string } | null> {
    return this.db.tx({ companyId, userId }, async (tx) => {
      const [row] = await tx
        .select({ provider: secrets.provider })
        .from(secrets)
        .where(and(eq(secrets.companyId, companyId), eq(secrets.id, secretId)))
        .limit(1);
      return row ?? null;
    });
  }
}
