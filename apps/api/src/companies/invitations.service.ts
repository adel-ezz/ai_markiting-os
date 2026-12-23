import { Injectable } from '@nestjs/common';
import { and, desc, eq, gt, sql } from 'drizzle-orm';
import {
  ErrorCode,
  INVITE_DAYS,
  ROLE_RANK,
  type InvitationCreate,
  type InvitationPreview,
  type InvitationView,
  type Role,
} from '@amos/shared';
import { AppException } from '../common/errors/app.exception.js';
import type { RequestMeta } from '../common/http/request-meta.js';
import { Db, isUniqueViolation, type Tx } from '../database/db.service.js';
import { companies, invitations, memberships } from '../database/schema/index.js';
import { AuditService } from '../audit/audit.service.js';
import { EmailService } from '../email/email.service.js';
import { generateToken, sha256 } from '../security/tokens.js';
import type { AuthContext, TenantContext } from '../auth/auth.context.js';
import { LicenseService } from '../licensing/license.service.js';

type Row = typeof invitations.$inferSelect;
const invalid = () =>
  new AppException(ErrorCode.TOKEN_INVALID, 'This invitation is invalid or has expired.');

/**
 * Email invitations (PP-05): random single-use tokens stored as hashes, 7-day expiry, role capped at
 * the inviter's rank, audited. The invitee (not yet a member) can read exactly one invitation: RLS
 * matches the token hash set for the transaction.
 */
@Injectable()
export class InvitationsService {
  constructor(
    private readonly db: Db,
    private readonly audit: AuditService,
    private readonly email: EmailService,
    private readonly license: LicenseService,
  ) {}

  async create(
    tenant: TenantContext,
    auth: AuthContext,
    input: InvitationCreate,
    meta: RequestMeta,
  ): Promise<InvitationView> {
    if (!tenant.role || ROLE_RANK[input.role] > ROLE_RANK[tenant.role])
      throw new AppException(
        ErrorCode.ROLE_ESCALATION_DENIED,
        'You cannot invite someone to a role above your own.',
      );
    const token = generateToken();
    const { row, companyName } = await this.db.tx(
      { companyId: tenant.companyId, userId: auth.userId },
      async (tx) => {
        // A new invitation replaces any pending one for the same address.
        await tx
          .update(invitations)
          .set({ status: 'revoked' })
          .where(
            and(
              eq(invitations.companyId, tenant.companyId),
              eq(invitations.email, input.email),
              eq(invitations.status, 'pending'),
            ),
          );
        const [created] = await tx
          .insert(invitations)
          .values({
            companyId: tenant.companyId,
            email: input.email,
            role: input.role,
            tokenHash: sha256(token),
            invitedBy: auth.userId,
            expiresAt: new Date(Date.now() + INVITE_DAYS * 86_400_000),
          })
          .returning();
        if (!created) throw new Error('invitation insert returned no row');
        const [company] = await tx
          .select({ name: companies.name })
          .from(companies)
          .where(eq(companies.id, tenant.companyId));
        await this.audit.record(
          tx,
          {
            action: 'member.invite',
            companyId: tenant.companyId,
            actorUserId: auth.userId,
            targetType: 'invitation',
            targetId: created.id,
            metadata: { role: input.role },
          },
          meta,
        );
        return { row: created, companyName: company?.name ?? '' };
      },
    );
    await this.email.send('invitation', input.email, auth.locale, {
      company: companyName,
      role: input.role,
      link: this.email.link('invite', token),
    });
    return view(row);
  }

  async list(tenant: TenantContext, auth: AuthContext): Promise<InvitationView[]> {
    const rows = await this.db.tx({ companyId: tenant.companyId, userId: auth.userId }, (tx) =>
      tx
        .select()
        .from(invitations)
        .where(eq(invitations.companyId, tenant.companyId))
        .orderBy(desc(invitations.createdAt))
        .limit(100),
    );
    return rows.map(view);
  }

  async revoke(tenant: TenantContext, auth: AuthContext, id: string, meta: RequestMeta) {
    await this.db.tx({ companyId: tenant.companyId, userId: auth.userId }, async (tx) => {
      const done = await tx
        .update(invitations)
        .set({ status: 'revoked' })
        .where(
          and(
            eq(invitations.id, id),
            eq(invitations.companyId, tenant.companyId),
            eq(invitations.status, 'pending'),
          ),
        )
        .returning({ id: invitations.id });
      if (!done.length) throw new AppException(ErrorCode.NOT_FOUND, 'Invitation not found.');
      await this.audit.record(
        tx,
        {
          action: 'member.invite_revoked',
          companyId: tenant.companyId,
          actorUserId: auth.userId,
          targetType: 'invitation',
          targetId: id,
        },
        meta,
      );
    });
  }

  /** What the invite link is for (company name, role), before signing in or accepting. */
  async preview(token: string): Promise<InvitationPreview> {
    const row = await this.db.tx({}, async (tx) => {
      await this.bindToken(tx, token);
      const [r] = await tx
        .select()
        .from(invitations)
        .where(
          and(
            eq(invitations.tokenHash, sha256(token)),
            eq(invitations.status, 'pending'),
            gt(invitations.expiresAt, new Date()),
          ),
        );
      return r;
    });
    if (!row) throw invalid();
    const [company] = await this.db.tx({ companyId: row.companyId }, (tx) =>
      tx.select({ name: companies.name }).from(companies).where(eq(companies.id, row.companyId)),
    );
    return {
      companyName: company?.name ?? '',
      role: row.role as Role,
      email: row.email,
      expiresAt: row.expiresAt.toISOString(),
    };
  }

  /**
   * Accepts atomically: the invitation is claimed (pending → accepted) and the membership created
   * in one transaction, so a token works exactly once. The signed-in account's verified email must
   * match the invited address.
   */
  async accept(
    auth: AuthContext,
    token: string,
    meta: RequestMeta,
  ): Promise<{ companyId: string }> {
    try {
      return await this.db.tx({ userId: auth.userId }, async (tx) => {
        await this.bindToken(tx, token);
        const [inv] = await tx
          .select()
          .from(invitations)
          .where(
            and(
              eq(invitations.tokenHash, sha256(token)),
              eq(invitations.status, 'pending'),
              gt(invitations.expiresAt, new Date()),
            ),
          )
          .for('update');
        if (!inv) throw invalid();
        if (inv.email !== auth.email || !auth.emailVerified)
          throw new AppException(
            ErrorCode.FORBIDDEN,
            'Sign in with the verified email address this invitation was sent to.',
          );
        await tx
          .update(invitations)
          .set({ status: 'accepted', acceptedBy: auth.userId, acceptedAt: new Date() })
          .where(eq(invitations.id, inv.id));
        // Switch the transaction to the company context for the membership and audit rows.
        await tx.execute(sql`SELECT set_config('app.company_id', ${inv.companyId}, true)`);
        await this.license.assertCanAddSeat(tx, auth.userId);
        await tx
          .insert(memberships)
          .values({ companyId: inv.companyId, userId: auth.userId, role: inv.role });
        await this.audit.record(
          tx,
          {
            action: 'member.invite_accepted',
            companyId: inv.companyId,
            actorUserId: auth.userId,
            targetType: 'invitation',
            targetId: inv.id,
            metadata: { role: inv.role },
          },
          meta,
        );
        return { companyId: inv.companyId };
      });
    } catch (err) {
      if (isUniqueViolation(err))
        throw new AppException(ErrorCode.CONFLICT, 'You are already a member of this company.');
      throw err;
    }
  }

  private bindToken(tx: Tx, token: string) {
    return tx.execute(sql`SELECT set_config('app.invite_token_hash', ${sha256(token)}, true)`);
  }
}

function view(r: Row): InvitationView {
  const expired = r.status === 'pending' && r.expiresAt <= new Date();
  return {
    id: r.id,
    email: r.email,
    role: r.role as Role,
    status: expired ? 'expired' : r.status,
    expiresAt: r.expiresAt.toISOString(),
    createdAt: r.createdAt.toISOString(),
  };
}
