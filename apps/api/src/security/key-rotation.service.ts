import { Injectable, Logger } from '@nestjs/common';
import { and, eq, isNotNull, ne } from 'drizzle-orm';
import { Db, type Tx } from '../database/db.service.js';
import {
  adConnections,
  adPlatformApps,
  companies,
  leads,
  oauthStates,
  secrets,
  users,
} from '../database/schema/index.js';
import { secretContext } from '../secrets/secrets.service.js';
import { appSecretContext } from '../integrations/ad-apps.service.js';
import { SecretVault } from './secret-vault.service.js';

export interface RotationReport {
  activeKeyVersion: number;
  rewrapped: Record<string, number>;
  /** Rows still sealed with another key version after the run (must be 0 before retiring keys). */
  remaining: Record<string, number>;
}

/**
 * Master-key rotation (PP-09, docs/SECURITY_OPERATIONS.md). Re-wraps every envelope-encrypted
 * data key under the active master key so an old key version can be retired. Tenant tables are
 * processed company by company inside that company's RLS context; each UPDATE is conditional on
 * the old version, so concurrent writes are never overwritten. Idempotent: re-running is safe.
 * The AAD strings below MUST match the ones used at encryption time in each service.
 */
@Injectable()
export class KeyRotationService {
  private readonly log = new Logger(KeyRotationService.name);

  constructor(
    private readonly db: Db,
    private readonly vault: SecretVault,
  ) {}

  /**
   * `only` restricts the run to given companies/users (rotation drills in a shared database);
   * the operational CLI always rotates everything.
   */
  async rotate(only?: { companyIds: string[]; userIds: string[] }): Promise<RotationReport> {
    const active = this.vault.active;
    if (active === undefined) throw new Error('Encryption keys are not configured.');
    const rewrapped: Record<string, number> = {};
    const remaining: Record<string, number> = {};
    const add = (r: Record<string, number>, k: string, n: number) => {
      r[k] = (r[k] ?? 0) + n;
    };

    // Global table: TOTP secrets.
    await this.db.tx({}, async (tx) => {
      const rows = await tx
        .select({ id: users.id, v: users.mfaKeyVersion, w: users.mfaWrappedKey })
        .from(users)
        .where(and(isNotNull(users.mfaKeyVersion), ne(users.mfaKeyVersion, active)));
      for (const r of rows.filter((x) => !only || only.userIds.includes(x.id))) {
        if (r.v === null || !r.w) continue;
        const next = this.vault.rewrap({ keyVersion: r.v, wrappedKey: r.w }, `mfa:${r.id}`);
        if (!next) continue;
        const res = await tx
          .update(users)
          .set({ mfaKeyVersion: next.keyVersion, mfaWrappedKey: next.wrappedKey })
          .where(and(eq(users.id, r.id), eq(users.mfaKeyVersion, r.v)));
        add(rewrapped, 'users.mfa', res.rowCount ?? 0);
      }
    });

    // Global table: ad-platform developer-app secrets (ADR-0028). Not part of scoped drills.
    if (!only)
      await this.db.tx({}, async (tx) => {
        const rows = await tx
          .select()
          .from(adPlatformApps)
          .where(ne(adPlatformApps.secretKeyVersion, active));
        for (const r of rows) {
          const next = this.vault.rewrap(
            { keyVersion: r.secretKeyVersion, wrappedKey: r.secretWrappedKey },
            appSecretContext(r.platform),
          );
          if (!next) continue;
          const res = await tx
            .update(adPlatformApps)
            .set({ secretKeyVersion: next.keyVersion, secretWrappedKey: next.wrappedKey })
            .where(
              and(
                eq(adPlatformApps.platform, r.platform),
                eq(adPlatformApps.secretKeyVersion, r.secretKeyVersion),
              ),
            );
          add(rewrapped, 'ad_platform_apps', res.rowCount ?? 0);
        }
        const left = await tx
          .select({ p: adPlatformApps.platform })
          .from(adPlatformApps)
          .where(ne(adPlatformApps.secretKeyVersion, active));
        add(remaining, 'ad_platform_apps', left.length);
      });

    // Company ids are listed through the maintenance role (RLS bypass is never used).
    const companyIds = only
      ? only.companyIds.map((id) => ({ id }))
      : await this.db.maintenance((tx) => tx.select({ id: companies.id }).from(companies));
    for (const { id: companyId } of companyIds) {
      await this.db.tx({ companyId }, async (tx) => {
        add(rewrapped, 'secrets', await this.secrets(tx, companyId, active));
        add(rewrapped, 'ad_connections', await this.adConnections(tx, companyId, active));
        add(rewrapped, 'oauth_states', await this.oauthStates(tx, companyId, active));
        add(rewrapped, 'leads.pii', await this.leads(tx, companyId, active));
        add(remaining, 'secrets', await this.count(tx, secrets, secrets.keyVersion, active));
        add(
          remaining,
          'ad_connections',
          await this.count(tx, adConnections, adConnections.tokenKeyVersion, active),
        );
        add(
          remaining,
          'oauth_states',
          await this.count(tx, oauthStates, oauthStates.verifierKeyVersion, active),
        );
        add(remaining, 'leads.pii', await this.count(tx, leads, leads.piiKeyVersion, active));
      });
    }
    const users_ = await this.db.tx({}, (tx) =>
      tx
        .select({ id: users.id })
        .from(users)
        .where(and(isNotNull(users.mfaKeyVersion), ne(users.mfaKeyVersion, active))),
    );
    remaining['users.mfa'] = users_.filter((x) => !only || only.userIds.includes(x.id)).length;
    this.log.log(`Key rotation to v${String(active)}: ${JSON.stringify({ rewrapped, remaining })}`);
    return { activeKeyVersion: active, rewrapped, remaining };
  }

  private async secrets(tx: Tx, companyId: string, active: number): Promise<number> {
    const rows = await tx
      .select({ id: secrets.id, v: secrets.keyVersion, w: secrets.wrappedKey })
      .from(secrets)
      .where(and(eq(secrets.companyId, companyId), ne(secrets.keyVersion, active)));
    let n = 0;
    for (const r of rows) {
      const next = this.vault.rewrap(
        { keyVersion: r.v, wrappedKey: r.w },
        secretContext(companyId, r.id),
      );
      if (!next) continue;
      const res = await tx
        .update(secrets)
        .set({ keyVersion: next.keyVersion, wrappedKey: next.wrappedKey })
        .where(and(eq(secrets.id, r.id), eq(secrets.keyVersion, r.v)));
      n += res.rowCount ?? 0;
    }
    return n;
  }

  private async adConnections(tx: Tx, companyId: string, active: number): Promise<number> {
    const rows = await tx
      .select({
        id: adConnections.id,
        platform: adConnections.platform,
        accountId: adConnections.accountId,
        v: adConnections.tokenKeyVersion,
        w: adConnections.tokenWrappedKey,
      })
      .from(adConnections)
      .where(
        and(eq(adConnections.companyId, companyId), ne(adConnections.tokenKeyVersion, active)),
      );
    let n = 0;
    for (const r of rows) {
      const ctx = `ad_connection:${companyId}:${r.platform}:${r.accountId}`;
      const next = this.vault.rewrap({ keyVersion: r.v, wrappedKey: r.w }, ctx);
      if (!next) continue;
      const res = await tx
        .update(adConnections)
        .set({ tokenKeyVersion: next.keyVersion, tokenWrappedKey: next.wrappedKey })
        .where(and(eq(adConnections.id, r.id), eq(adConnections.tokenKeyVersion, r.v)));
      n += res.rowCount ?? 0;
    }
    return n;
  }

  private async oauthStates(tx: Tx, companyId: string, active: number): Promise<number> {
    const rows = await tx
      .select({
        id: oauthStates.id,
        hash: oauthStates.stateHash,
        v: oauthStates.verifierKeyVersion,
        w: oauthStates.verifierWrappedKey,
      })
      .from(oauthStates)
      .where(and(eq(oauthStates.companyId, companyId), ne(oauthStates.verifierKeyVersion, active)));
    let n = 0;
    for (const r of rows) {
      const next = this.vault.rewrap(
        { keyVersion: r.v, wrappedKey: r.w },
        `oauth_state:${companyId}:${r.hash}`,
      );
      if (!next) continue;
      const res = await tx
        .update(oauthStates)
        .set({ verifierKeyVersion: next.keyVersion, verifierWrappedKey: next.wrappedKey })
        .where(and(eq(oauthStates.id, r.id), eq(oauthStates.verifierKeyVersion, r.v)));
      n += res.rowCount ?? 0;
    }
    return n;
  }

  private async leads(tx: Tx, companyId: string, active: number): Promise<number> {
    const rows = await tx
      .select({ id: leads.id, v: leads.piiKeyVersion, w: leads.piiWrappedKey })
      .from(leads)
      .where(
        and(
          eq(leads.companyId, companyId),
          isNotNull(leads.piiKeyVersion),
          ne(leads.piiKeyVersion, active),
        ),
      );
    let n = 0;
    for (const r of rows) {
      if (r.v === null || !r.w) continue;
      const next = this.vault.rewrap(
        { keyVersion: r.v, wrappedKey: r.w },
        `lead:${companyId}:${r.id}`,
      );
      if (!next) continue;
      const res = await tx
        .update(leads)
        .set({ piiKeyVersion: next.keyVersion, piiWrappedKey: next.wrappedKey })
        .where(and(eq(leads.id, r.id), eq(leads.piiKeyVersion, r.v)));
      n += res.rowCount ?? 0;
    }
    return n;
  }

  private async count(
    tx: Tx,
    table: typeof secrets | typeof adConnections | typeof oauthStates | typeof leads,
    column: Parameters<typeof ne>[0],
    active: number,
  ): Promise<number> {
    const rows = await tx.select({ id: table.id }).from(table).where(ne(column, active));
    return rows.length;
  }
}
