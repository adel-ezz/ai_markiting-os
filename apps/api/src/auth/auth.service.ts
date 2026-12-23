import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { and, eq, gt, isNull, lt, or, sql } from 'drizzle-orm';
import {
  ErrorCode,
  MFA_CHALLENGE_MINUTES,
  type LoginRequest,
  type MfaChallengeResponse,
  type MfaVerify,
  type RegisterRequest,
  type SessionResponse,
} from '@amos/shared';
import { AppException } from '../common/errors/app.exception.js';
import type { RequestMeta } from '../common/http/request-meta.js';
import { ENV, type Env } from '../config/env.js';
import { Db, isUniqueViolation, type Tx } from '../database/db.service.js';
import { mfaRecoveryCodes, sessions, userTokens, users } from '../database/schema/index.js';
import { AuditService } from '../audit/audit.service.js';
import { PasswordService } from '../security/password.service.js';
import { SecretVault } from '../security/secret-vault.service.js';
import { verifyTotp } from '../security/totp.js';
import { deriveCsrfToken, generateToken, sha256 } from '../security/tokens.js';
import type { AuthContext } from './auth.context.js';

const LAST_SEEN_RESOLUTION_MS = 60_000;

export interface IssuedSession {
  token: string;
  response: SessionResponse;
}

@Injectable()
export class AuthService implements OnModuleInit, OnModuleDestroy {
  private purgeTimer: NodeJS.Timeout | undefined;
  private readonly log = new Logger(AuthService.name);

  constructor(
    @Inject(ENV) private readonly env: Env,
    private readonly db: Db,
    private readonly passwords: PasswordService,
    private readonly audit: AuditService,
    private readonly vault: SecretVault,
  ) {}

  onModuleInit(): void {
    if (this.env.NODE_ENV === 'test') return;
    this.purgeTimer = setInterval(
      () => void this.purgeExpiredSessions().catch(() => undefined),
      3_600_000,
    );
    this.purgeTimer.unref();
  }

  onModuleDestroy(): void {
    clearInterval(this.purgeTimer);
  }

  async register(input: RegisterRequest, meta: RequestMeta): Promise<IssuedSession> {
    if (!this.env.ALLOW_SELF_REGISTRATION) {
      throw new AppException(
        ErrorCode.AUTH_REGISTRATION_DISABLED,
        'Self-registration is disabled.',
      );
    }
    const user = await this.createUser(input, false, meta);
    return this.db.tx({ userId: user.id }, (tx) => this.issueSession(tx, user, meta));
  }

  /** Creates a user (used by registration and the create-admin CLI). */
  async createUser(input: RegisterRequest, isPlatformAdmin: boolean, meta: RequestMeta) {
    this.passwords.assertStrong(input.password, input.email);
    const passwordHash = await this.passwords.hash(input.password);
    try {
      return await this.db.tx({}, async (tx) => {
        const [user] = await tx
          .insert(users)
          .values({
            email: input.email,
            passwordHash,
            displayName: input.displayName,
            locale: input.locale,
            isPlatformAdmin,
            // Operator-created platform admins are verified out of band.
            emailVerifiedAt: isPlatformAdmin ? new Date() : null,
          })
          .returning();
        if (!user) throw new Error('User insert returned no row');
        await this.audit.record(
          tx,
          {
            action: 'user.create',
            actorUserId: user.id,
            targetType: 'user',
            targetId: user.id,
            metadata: { isPlatformAdmin },
          },
          meta,
        );
        return user;
      });
    } catch (err) {
      if (isUniqueViolation(err))
        throw new AppException(ErrorCode.CONFLICT, 'An account with this email already exists.');
      throw err;
    }
  }

  async login(
    input: LoginRequest,
    meta: RequestMeta,
  ): Promise<IssuedSession | MfaChallengeResponse> {
    const invalid = () =>
      new AppException(
        ErrorCode.AUTH_INVALID_CREDENTIALS,
        'Invalid email or password, or the account is temporarily locked.',
      );

    const user = await this.db.tx(
      {},
      async (tx) => (await tx.select().from(users).where(eq(users.email, input.email)).limit(1))[0],
    );
    if (!user) {
      await this.passwords.verifyDummy(input.password);
      await this.db.tx({}, (tx) =>
        this.audit.record(
          tx,
          { action: 'auth.login', outcome: 'failure', metadata: { reason: 'unknown_user' } },
          meta,
        ),
      );
      throw invalid();
    }

    const locked = user.lockedUntil !== null && user.lockedUntil > new Date();
    const valid =
      !locked &&
      user.status === 'active' &&
      (await this.passwords.verify(user.passwordHash, input.password));

    if (!valid) {
      await this.db.tx({}, async (tx) => {
        if (!locked) await this.recordFailure(tx, user);
        const reason = locked ? 'locked' : user.status !== 'active' ? 'disabled' : 'bad_password';
        await this.audit.record(
          tx,
          {
            action: 'auth.login',
            outcome: 'failure',
            actorUserId: user.id,
            targetType: 'user',
            targetId: user.id,
            metadata: { reason },
          },
          meta,
        );
      });
      throw invalid();
    }

    if (user.mfaEnabledAt) {
      // Password is correct; a second factor is required before any session exists.
      const token = generateToken();
      const expiresAt = new Date(Date.now() + MFA_CHALLENGE_MINUTES * 60_000);
      await this.db.tx({}, async (tx) => {
        await tx.insert(userTokens).values({
          userId: user.id,
          purpose: 'mfa_challenge',
          tokenHash: sha256(token),
          expiresAt,
        });
        await this.audit.record(
          tx,
          {
            action: 'auth.mfa_challenge',
            actorUserId: user.id,
            targetType: 'user',
            targetId: user.id,
          },
          meta,
        );
      });
      return { mfaRequired: true, mfaToken: token, expiresAt: expiresAt.toISOString() };
    }
    return this.completeLogin(user, meta, 'password');
  }

  /** Second login step: TOTP code (replay-protected) or a single-use recovery code. */
  async verifyMfa(input: MfaVerify, meta: RequestMeta): Promise<IssuedSession> {
    const invalid = () =>
      new AppException(ErrorCode.MFA_INVALID, 'The code is invalid or the sign-in has expired.');
    const outcome = await this.db.tx({}, async (tx) => {
      const [challenge] = await tx
        .select()
        .from(userTokens)
        .where(
          and(
            eq(userTokens.tokenHash, sha256(input.mfaToken)),
            eq(userTokens.purpose, 'mfa_challenge'),
            isNull(userTokens.usedAt),
            gt(userTokens.expiresAt, new Date()),
          ),
        )
        .for('update');
      if (!challenge) return null;
      const [user] = await tx
        .select()
        .from(users)
        .where(eq(users.id, challenge.userId))
        .for('update');
      if (!user?.mfaEnabledAt || user.status !== 'active') return null;
      if (user.lockedUntil && user.lockedUntil > new Date()) return { user, ok: false as const };
      let ok = false;
      let method: 'totp' | 'recovery_code' = 'totp';
      if (input.code !== undefined) {
        const step = verifyTotp(this.mfaSecret(user), input.code);
        ok = step !== null && step > (user.mfaLastStep ?? -1);
        if (ok) await tx.update(users).set({ mfaLastStep: step }).where(eq(users.id, user.id));
      } else if (input.recoveryCode !== undefined) {
        method = 'recovery_code';
        const used = await tx
          .update(mfaRecoveryCodes)
          .set({ usedAt: new Date() })
          .where(
            and(
              eq(mfaRecoveryCodes.userId, user.id),
              eq(mfaRecoveryCodes.codeHash, sha256(`recovery:${input.recoveryCode}`)),
              isNull(mfaRecoveryCodes.usedAt),
            ),
          )
          .returning({ id: mfaRecoveryCodes.id });
        ok = used.length === 1;
      }
      if (!ok) {
        await this.recordFailure(tx, user);
        await this.audit.record(
          tx,
          {
            action: 'auth.mfa_verify',
            outcome: 'failure',
            actorUserId: user.id,
            targetType: 'user',
            targetId: user.id,
            metadata: { method },
          },
          meta,
        );
        return { user, ok: false as const };
      }
      await tx
        .update(userTokens)
        .set({ usedAt: new Date() })
        .where(eq(userTokens.id, challenge.id));
      return { user, ok: true as const, method };
    });
    if (!outcome?.ok) throw invalid();
    return this.completeLogin(outcome.user, meta, outcome.method);
  }

  /** Decrypts the user's TOTP secret (AAD binds it to the user). */
  mfaSecret(user: typeof users.$inferSelect): string {
    if (user.mfaKeyVersion === null || !user.mfaWrappedKey || !user.mfaCiphertext)
      throw new AppException(ErrorCode.MFA_INVALID, 'MFA is not set up.');
    return this.vault.decrypt(
      {
        keyVersion: user.mfaKeyVersion,
        wrappedKey: user.mfaWrappedKey,
        ciphertext: user.mfaCiphertext,
      },
      `mfa:${user.id}`,
    );
  }

  /**
   * PP-08: progressive lockout. The first lock lasts 1 minute and doubles with each further failure
   * up to LOGIN_LOCK_MINUTES, so an attacker who knows an email cannot lock it out for long, and a
   * password reset (or a platform admin) always clears it.
   */
  private async recordFailure(tx: Tx, user: typeof users.$inferSelect): Promise<void> {
    const failures = user.failedLoginCount + 1;
    const over = failures - this.env.LOGIN_MAX_FAILURES;
    const lockMinutes = over >= 0 ? Math.min(this.env.LOGIN_LOCK_MINUTES, 2 ** over) : 0;
    await tx
      .update(users)
      .set({
        failedLoginCount: sql`${users.failedLoginCount} + 1`,
        lockedUntil:
          lockMinutes > 0 ? new Date(Date.now() + lockMinutes * 60_000) : user.lockedUntil,
      })
      .where(eq(users.id, user.id));
    if (lockMinutes > 0)
      // Structured security event for log-based alerting (PP-06); no email or IP in the message.
      this.log.warn(
        JSON.stringify({
          event: 'security_alert',
          kind: 'account_locked',
          userId: user.id,
          lockMinutes,
        }),
      );
  }

  private completeLogin(
    user: typeof users.$inferSelect,
    meta: RequestMeta,
    method: 'password' | 'totp' | 'recovery_code',
  ): Promise<IssuedSession> {
    return this.db.tx({ userId: user.id }, async (tx) => {
      await tx
        .update(users)
        .set({ failedLoginCount: 0, lockedUntil: null, lastLoginAt: new Date() })
        .where(eq(users.id, user.id));
      await this.audit.record(
        tx,
        {
          action: 'auth.login',
          actorUserId: user.id,
          targetType: 'user',
          targetId: user.id,
          metadata: { method },
        },
        meta,
      );
      return this.issueSession(tx, user, meta);
    });
  }

  /** Issues a fresh session (used after a password reset or email verification re-login). */
  issueFor(tx: Tx, user: typeof users.$inferSelect, meta: RequestMeta): Promise<IssuedSession> {
    return this.issueSession(tx, user, meta);
  }

  /** Resolves a session token to an auth context, enforcing absolute and idle expiry. */
  async validate(token: string): Promise<AuthContext | null> {
    if (token.length < 20 || token.length > 100) return null;
    const now = new Date();
    return this.db.tx({}, async (tx) => {
      const [row] = await tx
        .select({ session: sessions, user: users })
        .from(sessions)
        .innerJoin(users, eq(users.id, sessions.userId))
        .where(
          and(
            eq(sessions.tokenHash, sha256(token)),
            isNull(sessions.revokedAt),
            gt(sessions.expiresAt, now),
          ),
        )
        .limit(1);
      if (!row || row.user.status !== 'active') return null;
      const idleLimit = row.session.lastSeenAt.getTime() + this.env.SESSION_IDLE_MINUTES * 60_000;
      if (idleLimit < now.getTime()) return null;
      if (now.getTime() - row.session.lastSeenAt.getTime() > LAST_SEEN_RESOLUTION_MS) {
        await tx.update(sessions).set({ lastSeenAt: now }).where(eq(sessions.id, row.session.id));
      }
      return {
        userId: row.user.id,
        sessionId: row.session.id,
        email: row.user.email,
        displayName: row.user.displayName,
        locale: row.user.locale,
        isPlatformAdmin: row.user.isPlatformAdmin,
        emailVerified: row.user.emailVerifiedAt !== null,
        mfaEnabled: row.user.mfaEnabledAt !== null,
        csrfToken: deriveCsrfToken(token),
        expiresAt: row.session.expiresAt,
      };
    });
  }

  async logout(auth: AuthContext, meta: RequestMeta, allSessions = false): Promise<void> {
    await this.db.tx({ userId: auth.userId }, async (tx) => {
      await tx
        .update(sessions)
        .set({ revokedAt: new Date() })
        .where(
          and(
            eq(sessions.userId, auth.userId),
            isNull(sessions.revokedAt),
            allSessions ? undefined : eq(sessions.id, auth.sessionId),
          ),
        );
      await this.audit.record(
        tx,
        {
          action: allSessions ? 'auth.logout_all' : 'auth.logout',
          actorUserId: auth.userId,
          targetType: 'session',
          targetId: auth.sessionId,
        },
        meta,
      );
    });
  }

  toResponse(auth: AuthContext): SessionResponse {
    return {
      user: {
        id: auth.userId,
        email: auth.email,
        displayName: auth.displayName,
        locale: auth.locale,
        isPlatformAdmin: auth.isPlatformAdmin,
        emailVerified: auth.emailVerified,
        mfaEnabled: auth.mfaEnabled,
      },
      csrfToken: auth.csrfToken,
      expiresAt: auth.expiresAt.toISOString(),
    };
  }

  async purgeExpiredSessions(): Promise<void> {
    const cutoff = new Date(Date.now() - 7 * 86_400_000);
    await this.db.tx({}, (tx) =>
      tx.delete(sessions).where(or(lt(sessions.expiresAt, cutoff), lt(sessions.revokedAt, cutoff))),
    );
  }

  private async issueSession(
    tx: Tx,
    user: typeof users.$inferSelect,
    meta: RequestMeta,
  ): Promise<IssuedSession> {
    const token = generateToken();
    const expiresAt = new Date(Date.now() + this.env.SESSION_TTL_HOURS * 3_600_000);
    const [session] = await tx
      .insert(sessions)
      .values({
        userId: user.id,
        tokenHash: sha256(token),
        expiresAt,
        userAgent: meta.userAgent,
        ipAddress: meta.ip,
      })
      .returning({ id: sessions.id });
    if (!session) throw new Error('Session insert returned no row');
    const auth: AuthContext = {
      userId: user.id,
      sessionId: session.id,
      email: user.email,
      displayName: user.displayName,
      locale: user.locale,
      isPlatformAdmin: user.isPlatformAdmin,
      emailVerified: user.emailVerifiedAt !== null,
      mfaEnabled: user.mfaEnabledAt !== null,
      csrfToken: deriveCsrfToken(token),
      expiresAt,
    };
    return { token, response: this.toResponse(auth) };
  }
}
