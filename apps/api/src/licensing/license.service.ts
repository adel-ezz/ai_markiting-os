import { readFileSync } from 'node:fs';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import type { KeyObject } from 'node:crypto';
import {
  ErrorCode,
  licenseAllowsWrites,
  type LicenseFeature,
  type LicenseStatus,
} from '@amos/shared';
import { ENV, type Env } from '../config/env.js';
import { Db, type Tx } from '../database/db.service.js';
import { AppException } from '../common/errors/app.exception.js';
import { licenseStatus, parsePublicKey } from './license-token.js';
import { VENDOR_LICENSE_PUBLIC_KEY } from './vendor-key.js';

/** Serialises limit checks across concurrent requests (transaction-scoped advisory lock). */
const LICENSE_LOCK_KEY = 0x414d4f53; // 'AMOS'

interface Usage {
  companies: number;
  seats: number;
  userHasSeat: boolean;
}

/**
 * Offline license enforcement (Phase 14, ADR-0026). The token is read once at startup; its state is
 * re-evaluated against the clock on every check, so expiry takes effect without a restart.
 */
@Injectable()
export class LicenseService {
  private readonly log = new Logger(LicenseService.name);
  private readonly token: string | null;
  private readonly publicKey: KeyObject | null;

  constructor(
    @Inject(ENV) private readonly env: Env,
    private readonly db: Db,
  ) {
    this.token = this.loadToken();
    this.publicKey = parsePublicKey(env.AMOS_LICENSE_PUBLIC_KEY ?? VENDOR_LICENSE_PUBLIC_KEY);
    const s = this.status();
    if (s.state === 'development')
      this.log.warn('No license installed: unlicensed development mode.');
    else if (!licenseAllowsWrites(s.state))
      this.log.error(
        `License ${s.state}${s.reason ? ` (${s.reason})` : ''}: the system is read-only.`,
      );
    else this.log.log(`License ${s.state}: ${s.edition ?? ''} for ${s.licensee ?? ''}.`);
  }

  private loadToken(): string | null {
    if (this.env.AMOS_LICENSE?.trim()) return this.env.AMOS_LICENSE.trim();
    if (!this.env.AMOS_LICENSE_FILE) return null;
    try {
      return readFileSync(this.env.AMOS_LICENSE_FILE, 'utf8').trim() || null;
    } catch (err) {
      // A configured but missing/unreadable file must not silently become "development" mode.
      const missing = (err as NodeJS.ErrnoException).code === 'ENOENT';
      this.log.error(
        missing
          ? 'No license installed at AMOS_LICENSE_FILE (docs/LICENSING.md).'
          : 'AMOS_LICENSE_FILE could not be read.',
      );
      return 'unreadable';
    }
  }

  status(now = new Date()): LicenseStatus {
    return licenseStatus({
      token: this.token,
      publicKey: this.publicKey,
      production: this.env.NODE_ENV === 'production',
      now,
    });
  }

  /** Status with installation-wide usage, for platform admins. */
  async statusWithUsage(): Promise<LicenseStatus> {
    const u = await this.db.tx({}, (tx) => this.usage(tx, null));
    return { ...this.status(), usage: { companies: u.companies, users: u.seats } };
  }

  writesAllowed(): boolean {
    return licenseAllowsWrites(this.status().state);
  }

  hasFeature(feature: LicenseFeature): boolean {
    const s = this.status();
    return (
      s.state === 'development' || (licenseAllowsWrites(s.state) && s.features.includes(feature))
    );
  }

  /** Call inside the transaction that creates a company, before inserting it. */
  async assertCanAddCompany(tx: Tx): Promise<void> {
    const max = this.status().limits.maxCompanies;
    if (max === null) return;
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${LICENSE_LOCK_KEY})`);
    const u = await this.usage(tx, null);
    if (u.companies >= max)
      throw new AppException(
        ErrorCode.LICENSE_LIMIT_REACHED,
        `Your license allows ${String(max)} companies. Contact your vendor to extend it.`,
      );
  }

  /** Call inside the transaction that gives `userId` a membership, before inserting it. */
  async assertCanAddSeat(tx: Tx, userId: string): Promise<void> {
    const max = this.status().limits.maxUsers;
    if (max === null) return;
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${LICENSE_LOCK_KEY})`);
    const u = await this.usage(tx, userId);
    if (!u.userHasSeat && u.seats >= max)
      throw new AppException(
        ErrorCode.LICENSE_LIMIT_REACHED,
        `Your license allows ${String(max)} users. Contact your vendor to extend it.`,
      );
  }

  private async usage(tx: Tx, userId: string | null): Promise<Usage> {
    const res = await tx.execute<{ companies: number; seats: number; user_has_seat: boolean }>(
      sql`SELECT * FROM app_license_usage(${userId}::uuid)`,
    );
    const row = res.rows[0];
    return {
      companies: row?.companies ?? 0,
      seats: row?.seats ?? 0,
      userHasSeat: row?.user_has_seat ?? false,
    };
  }
}
