import { Injectable } from '@nestjs/common';
import { and, eq, gt, isNull, ne } from 'drizzle-orm';
import {
  ErrorCode,
  RECOVERY_CODE_COUNT,
  RESET_TOKEN_MINUTES,
  VERIFY_TOKEN_MINUTES,
  type EmailChange,
  type MfaEnabledResponse,
  type MfaSetupResponse,
  type PasswordChange,
  type PasswordReset,
} from '@amos/shared';
import { AppException } from '../common/errors/app.exception.js';
import type { RequestMeta } from '../common/http/request-meta.js';
import { Db, isUniqueViolation, type Tx } from '../database/db.service.js';
import { mfaRecoveryCodes, sessions, userTokens, users } from '../database/schema/index.js';
import { AuditService } from '../audit/audit.service.js';
import { EmailService } from '../email/email.service.js';
import { PasswordService } from '../security/password.service.js';
import { SecretVault } from '../security/secret-vault.service.js';
import {
  generateRecoveryCode,
  generateTotpSecret,
  otpauthUri,
  verifyTotp,
} from '../security/totp.js';
import { generateToken, sha256 } from '../security/tokens.js';
import type { AuthContext } from './auth.context.js';
import { AuthService } from './auth.service.js';

type UserRow = typeof users.$inferSelect;
type Purpose = 'password_reset' | 'email_verify';

/**
 * Account self-service (Phase 13, SECURITY.md PP-01…PP-03): password reset and change, email
 * verification and change, MFA enrolment. Tokens are random, stored only as hashes, single-use and
 * short-lived; responses never reveal whether an email address has an account.
 */
@Injectable()
export class AccountService {
  constructor(
    private readonly db: Db,
    private readonly audit: AuditService,
    private readonly passwords: PasswordService,
    private readonly vault: SecretVault,
    private readonly email: EmailService,
    private readonly auth: AuthService,
  ) {}

  // ---- password reset (PP-02) ----------------------------------------------------------------

  async requestPasswordReset(address: string, meta: RequestMeta): Promise<void> {
    const issued = await this.db.tx({}, async (tx) => {
      const [user] = await tx.select().from(users).where(eq(users.email, address)).limit(1);
      if (!user || user.status !== 'active') return null;
      const token = await this.issueToken(tx, user.id, 'password_reset', RESET_TOKEN_MINUTES);
      await this.audit.record(
        tx,
        {
          action: 'auth.password_reset_requested',
          actorUserId: user.id,
          targetType: 'user',
          targetId: user.id,
        },
        meta,
      );
      return { user, token };
    });
    if (issued) {
      // Not awaited: the response time must not reveal whether the account exists.
      void this.email.send('password_reset', issued.user.email, issued.user.locale, {
        link: this.email.link('reset', issued.token),
        minutes: String(RESET_TOKEN_MINUTES),
      });
    }
  }

  async resetPassword(input: PasswordReset, meta: RequestMeta): Promise<void> {
    await this.db.tx({}, async (tx) => {
      const { user, tokenId } = await this.consumeToken(tx, input.token, 'password_reset');
      this.passwords.assertStrong(input.password, user.email);
      const passwordHash = await this.passwords.hash(input.password);
      await tx
        .update(users)
        .set({
          passwordHash,
          failedLoginCount: 0,
          lockedUntil: null,
          // Receiving the reset email proves control of the mailbox.
          emailVerifiedAt: user.emailVerifiedAt ?? new Date(),
          updatedAt: new Date(),
        })
        .where(eq(users.id, user.id));
      await this.revokeSessions(tx, user.id);
      // Any other outstanding reset links die with this one.
      await tx
        .update(userTokens)
        .set({ usedAt: new Date() })
        .where(
          and(
            eq(userTokens.userId, user.id),
            eq(userTokens.purpose, 'password_reset'),
            isNull(userTokens.usedAt),
            ne(userTokens.id, tokenId),
          ),
        );
      await this.audit.record(
        tx,
        {
          action: 'auth.password_reset',
          actorUserId: user.id,
          targetType: 'user',
          targetId: user.id,
        },
        meta,
      );
    });
  }

  async changePassword(
    actor: AuthContext,
    input: PasswordChange,
    meta: RequestMeta,
  ): Promise<void> {
    const user = await this.loadUser(actor.userId);
    if (!(await this.passwords.verify(user.passwordHash, input.currentPassword)))
      throw new AppException(ErrorCode.AUTH_INVALID_CREDENTIALS, 'The current password is wrong.');
    this.passwords.assertStrong(input.newPassword, user.email);
    const passwordHash = await this.passwords.hash(input.newPassword);
    await this.db.tx({ userId: user.id }, async (tx) => {
      await tx
        .update(users)
        .set({ passwordHash, updatedAt: new Date() })
        .where(eq(users.id, user.id));
      await this.revokeSessions(tx, user.id, actor.sessionId);
      await this.audit.record(
        tx,
        {
          action: 'auth.password_change',
          actorUserId: user.id,
          targetType: 'user',
          targetId: user.id,
        },
        meta,
      );
    });
  }

  // ---- email verification and change (PP-03) -------------------------------------------------

  async sendVerification(actor: AuthContext): Promise<void> {
    const user = await this.loadUser(actor.userId);
    if (user.emailVerifiedAt) return;
    const token = await this.db.tx({}, (tx) =>
      this.issueToken(tx, user.id, 'email_verify', VERIFY_TOKEN_MINUTES, { email: user.email }),
    );
    await this.email.send('email_verify', user.email, user.locale, {
      link: this.email.link('verify-email', token),
    });
  }

  /** Called after registration (no auth context yet). */
  async sendVerificationFor(userId: string): Promise<void> {
    const user = await this.loadUser(userId);
    const token = await this.db.tx({}, (tx) =>
      this.issueToken(tx, user.id, 'email_verify', VERIFY_TOKEN_MINUTES, { email: user.email }),
    );
    await this.email.send('email_verify', user.email, user.locale, {
      link: this.email.link('verify-email', token),
    });
  }

  async requestEmailChange(
    actor: AuthContext,
    input: EmailChange,
    meta: RequestMeta,
  ): Promise<void> {
    const user = await this.loadUser(actor.userId);
    if (!(await this.passwords.verify(user.passwordHash, input.password)))
      throw new AppException(ErrorCode.AUTH_INVALID_CREDENTIALS, 'The password is wrong.');
    if (input.newEmail === user.email) return;
    const token = await this.db.tx({}, async (tx) => {
      const t = await this.issueToken(tx, user.id, 'email_verify', VERIFY_TOKEN_MINUTES, {
        email: input.newEmail,
      });
      await this.audit.record(
        tx,
        {
          action: 'auth.email_change_requested',
          actorUserId: user.id,
          targetType: 'user',
          targetId: user.id,
        },
        meta,
      );
      return t;
    });
    await this.email.send('email_change', input.newEmail, user.locale, {
      link: this.email.link('verify-email', token),
    });
  }

  /** Confirms a verification link: marks the address verified (and switches to it for a change). */
  async verifyEmail(token: string, meta: RequestMeta): Promise<void> {
    try {
      await this.db.tx({}, async (tx) => {
        const { user, data } = await this.consumeToken(tx, token, 'email_verify');
        const address = data['email'] ?? user.email;
        const changed = address !== user.email;
        await tx
          .update(users)
          .set({ email: address, emailVerifiedAt: new Date(), updatedAt: new Date() })
          .where(eq(users.id, user.id));
        // A changed sign-in address ends every existing session.
        if (changed) await this.revokeSessions(tx, user.id);
        await this.audit.record(
          tx,
          {
            action: changed ? 'auth.email_changed' : 'auth.email_verified',
            actorUserId: user.id,
            targetType: 'user',
            targetId: user.id,
          },
          meta,
        );
      });
    } catch (err) {
      if (isUniqueViolation(err))
        throw new AppException(ErrorCode.CONFLICT, 'That email address is already in use.');
      throw err;
    }
  }

  // ---- MFA enrolment (PP-01) -----------------------------------------------------------------

  async mfaSetup(actor: AuthContext, meta: RequestMeta): Promise<MfaSetupResponse> {
    const user = await this.loadUser(actor.userId);
    if (user.mfaEnabledAt) throw new AppException(ErrorCode.CONFLICT, 'MFA is already enabled.');
    const secret = generateTotpSecret();
    const sealed = this.vault.encrypt(secret, `mfa:${user.id}`);
    await this.db.tx({ userId: user.id }, async (tx) => {
      await tx
        .update(users)
        .set({
          mfaKeyVersion: sealed.keyVersion,
          mfaWrappedKey: sealed.wrappedKey,
          mfaCiphertext: sealed.ciphertext,
          mfaLastStep: null,
        })
        .where(eq(users.id, user.id));
      await this.audit.record(
        tx,
        { action: 'auth.mfa_setup', actorUserId: user.id, targetType: 'user', targetId: user.id },
        meta,
      );
    });
    return { secret, otpauthUri: otpauthUri(secret, user.email) };
  }

  async mfaEnable(
    actor: AuthContext,
    code: string,
    meta: RequestMeta,
  ): Promise<MfaEnabledResponse> {
    const user = await this.loadUser(actor.userId);
    if (user.mfaEnabledAt) throw new AppException(ErrorCode.CONFLICT, 'MFA is already enabled.');
    const step = verifyTotp(this.auth.mfaSecret(user), code);
    if (step === null) throw new AppException(ErrorCode.MFA_INVALID, 'The code is not valid.');
    const codes = Array.from({ length: RECOVERY_CODE_COUNT }, generateRecoveryCode);
    await this.db.tx({ userId: user.id }, async (tx) => {
      await tx
        .update(users)
        .set({ mfaEnabledAt: new Date(), mfaLastStep: step })
        .where(eq(users.id, user.id));
      await tx.delete(mfaRecoveryCodes).where(eq(mfaRecoveryCodes.userId, user.id));
      await tx.insert(mfaRecoveryCodes).values(
        codes.map((c) => ({
          userId: user.id,
          codeHash: sha256(`recovery:${c.replace('-', '')}`),
        })),
      );
      // Other sessions were established with a single factor.
      await this.revokeSessions(tx, user.id, actor.sessionId);
      await this.audit.record(
        tx,
        { action: 'auth.mfa_enabled', actorUserId: user.id, targetType: 'user', targetId: user.id },
        meta,
      );
    });
    return { recoveryCodes: codes };
  }

  async mfaDisable(
    actor: AuthContext,
    input: { password: string; code: string },
    meta: RequestMeta,
  ): Promise<void> {
    const user = await this.loadUser(actor.userId);
    if (!user.mfaEnabledAt) return;
    const passwordOk = await this.passwords.verify(user.passwordHash, input.password);
    const step = verifyTotp(this.auth.mfaSecret(user), input.code);
    if (!passwordOk || step === null || step <= (user.mfaLastStep ?? -1))
      throw new AppException(ErrorCode.MFA_INVALID, 'The password or code is not valid.');
    await this.db.tx({ userId: user.id }, async (tx) => {
      await tx
        .update(users)
        .set({
          mfaEnabledAt: null,
          mfaKeyVersion: null,
          mfaWrappedKey: null,
          mfaCiphertext: null,
          mfaLastStep: null,
        })
        .where(eq(users.id, user.id));
      await tx.delete(mfaRecoveryCodes).where(eq(mfaRecoveryCodes.userId, user.id));
      await this.audit.record(
        tx,
        {
          action: 'auth.mfa_disabled',
          actorUserId: user.id,
          targetType: 'user',
          targetId: user.id,
        },
        meta,
      );
    });
  }

  // ---- helpers ---------------------------------------------------------------------------------

  private async loadUser(id: string): Promise<UserRow> {
    const [user] = await this.db.tx({}, (tx) => tx.select().from(users).where(eq(users.id, id)));
    if (!user) throw new AppException(ErrorCode.UNAUTHENTICATED, 'Authentication required.');
    return user;
  }

  /** Creates a token; earlier unused tokens of the same purpose are invalidated. */
  private async issueToken(
    tx: Tx,
    userId: string,
    purpose: Purpose,
    minutes: number,
    data: Record<string, string> = {},
  ): Promise<string> {
    await tx
      .update(userTokens)
      .set({ usedAt: new Date() })
      .where(
        and(
          eq(userTokens.userId, userId),
          eq(userTokens.purpose, purpose),
          isNull(userTokens.usedAt),
        ),
      );
    const token = generateToken();
    await tx.insert(userTokens).values({
      userId,
      purpose,
      tokenHash: sha256(token),
      data,
      expiresAt: new Date(Date.now() + minutes * 60_000),
    });
    return token;
  }

  /** Atomically claims a valid token (row lock + used_at), so it can be used exactly once. */
  private async consumeToken(tx: Tx, token: string, purpose: Purpose) {
    const [row] = await tx
      .update(userTokens)
      .set({ usedAt: new Date() })
      .where(
        and(
          eq(userTokens.tokenHash, sha256(token)),
          eq(userTokens.purpose, purpose),
          isNull(userTokens.usedAt),
          gt(userTokens.expiresAt, new Date()),
        ),
      )
      .returning();
    if (!row)
      throw new AppException(ErrorCode.TOKEN_INVALID, 'This link is invalid or has expired.');
    const [user] = await tx.select().from(users).where(eq(users.id, row.userId)).for('update');
    if (!user || user.status !== 'active')
      throw new AppException(ErrorCode.TOKEN_INVALID, 'This link is invalid or has expired.');
    return { user, data: row.data, tokenId: row.id };
  }

  private revokeSessions(tx: Tx, userId: string, keepSessionId?: string) {
    return tx
      .update(sessions)
      .set({ revokedAt: new Date() })
      .where(
        and(
          eq(sessions.userId, userId),
          isNull(sessions.revokedAt),
          keepSessionId ? ne(sessions.id, keepSessionId) : undefined,
        ),
      );
  }
}
