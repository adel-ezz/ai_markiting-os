import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { and, asc, eq } from 'drizzle-orm';
import {
  ErrorCode,
  ROLE_PERMISSIONS,
  ROLE_RANK,
  Role,
  type CreateCompanyRequest,
  type Permission,
  type updateCompanySchema,
} from '@amos/shared';
import type { z } from 'zod';
import { AppException } from '../common/errors/app.exception.js';
import type { RequestMeta } from '../common/http/request-meta.js';
import { Db, isUniqueViolation, type Tx } from '../database/db.service.js';
import { companies, memberships, users } from '../database/schema/index.js';
import { AuditService } from '../audit/audit.service.js';
import type { AuthContext, TenantContext } from '../auth/auth.context.js';
import { LicenseService } from '../licensing/license.service.js';

type CompanyUpdate = z.infer<typeof updateCompanySchema>;

@Injectable()
export class CompaniesService {
  constructor(
    private readonly db: Db,
    private readonly audit: AuditService,
    private readonly license: LicenseService,
  ) {}

  /** Creates a company; the creator becomes its owner. Company + membership + audit are atomic. */
  async create(auth: AuthContext, input: CreateCompanyRequest, meta: RequestMeta) {
    const companyId = randomUUID();
    try {
      return await this.db.tx({ companyId, userId: auth.userId }, async (tx) => {
        await this.license.assertCanAddCompany(tx);
        await this.license.assertCanAddSeat(tx, auth.userId);
        const [company] = await tx
          .insert(companies)
          .values({ id: companyId, ...input })
          .returning();
        await tx
          .insert(memberships)
          .values({ companyId, userId: auth.userId, role: Role.COMPANY_OWNER });
        await this.audit.record(
          tx,
          {
            action: 'company.create',
            companyId,
            actorUserId: auth.userId,
            targetType: 'company',
            targetId: companyId,
            metadata: { slug: input.slug },
          },
          meta,
        );
        return { ...company, myRole: Role.COMPANY_OWNER };
      });
    } catch (err) {
      if (isUniqueViolation(err))
        throw new AppException(ErrorCode.CONFLICT, 'This company slug is already taken.');
      throw err;
    }
  }

  /** Companies the user belongs to (RLS: visible through the user's memberships only). */
  listForUser(auth: AuthContext) {
    return this.db.tx({ userId: auth.userId }, (tx) =>
      tx
        .select({
          id: companies.id,
          name: companies.name,
          slug: companies.slug,
          locale: companies.locale,
          myRole: memberships.role,
        })
        .from(memberships)
        .innerJoin(companies, eq(companies.id, memberships.companyId))
        .where(eq(memberships.userId, auth.userId))
        .orderBy(asc(companies.name)),
    );
  }

  async get(tenant: TenantContext, auth: AuthContext) {
    const company = await this.db.tx(
      { companyId: tenant.companyId, userId: auth.userId },
      async (tx) =>
        (await tx.select().from(companies).where(eq(companies.id, tenant.companyId)).limit(1))[0],
    );
    if (!company) throw new AppException(ErrorCode.NOT_FOUND, 'Company not found.');
    return { ...company, myRole: tenant.role };
  }

  /**
   * The user's CURRENT permissions in a company, read from the database at call time. Used to
   * re-validate authority at execution time (e.g. AI tools, approved actions) so that a role
   * change or removal takes effect immediately.
   */
  async currentPermissions(companyId: string, userId: string): Promise<readonly Permission[]> {
    const [m] = await this.db.tx({ companyId, userId }, (tx) =>
      tx
        .select({ role: memberships.role })
        .from(memberships)
        .where(and(eq(memberships.companyId, companyId), eq(memberships.userId, userId)))
        .limit(1),
    );
    return m ? ROLE_PERMISSIONS[m.role as Role] : [];
  }

  /** Minimal company profile for AI context and tools (RLS-scoped). */
  async profile(companyId: string, userId: string) {
    const [company] = await this.db.tx({ companyId, userId }, (tx) =>
      tx
        .select({
          id: companies.id,
          name: companies.name,
          slug: companies.slug,
          locale: companies.locale,
          timezone: companies.timezone,
          autonomyLevel: companies.autonomyLevel,
        })
        .from(companies)
        .where(eq(companies.id, companyId))
        .limit(1),
    );
    if (!company) throw new AppException(ErrorCode.NOT_FOUND, 'Company not found.');
    return company;
  }

  async update(tenant: TenantContext, auth: AuthContext, input: CompanyUpdate, meta: RequestMeta) {
    return this.db.tx({ companyId: tenant.companyId, userId: auth.userId }, async (tx) => {
      const [company] = await tx
        .update(companies)
        .set({ ...input, updatedAt: new Date() })
        .where(eq(companies.id, tenant.companyId))
        .returning();
      if (!company) throw new AppException(ErrorCode.NOT_FOUND, 'Company not found.');
      await this.audit.record(
        tx,
        {
          action: 'company.update',
          companyId: tenant.companyId,
          actorUserId: auth.userId,
          targetType: 'company',
          targetId: tenant.companyId,
          metadata: { fields: Object.keys(input) },
        },
        meta,
      );
      return { ...company, myRole: tenant.role };
    });
  }

  /**
   * Hard-deletes the company and all tenant data (FK cascade). The company's audit trail is
   * retained, and a platform-level audit record (no personal data) documents the deletion.
   */
  async delete(
    tenant: TenantContext,
    auth: AuthContext,
    confirmSlug: string,
    meta: RequestMeta,
  ): Promise<void> {
    await this.db.tx({ companyId: tenant.companyId, userId: auth.userId }, async (tx) => {
      const [company] = await tx
        .select({ slug: companies.slug })
        .from(companies)
        .where(eq(companies.id, tenant.companyId));
      if (!company) throw new AppException(ErrorCode.NOT_FOUND, 'Company not found.');
      if (company.slug !== confirmSlug)
        throw new AppException(ErrorCode.VALIDATION_FAILED, 'Confirmation slug does not match.');
      await tx.delete(companies).where(eq(companies.id, tenant.companyId));
      await this.audit.record(
        tx,
        {
          action: 'company.delete',
          companyId: null,
          actorUserId: auth.userId,
          targetType: 'company',
          targetId: tenant.companyId,
          metadata: { slug: company.slug },
        },
        meta,
      );
    });
  }

  // ---- Members -------------------------------------------------------------------------------

  listMembers(tenant: TenantContext, auth: AuthContext) {
    return this.db.tx({ companyId: tenant.companyId, userId: auth.userId }, (tx) =>
      tx
        .select({
          userId: users.id,
          email: users.email,
          displayName: users.displayName,
          role: memberships.role,
          joinedAt: memberships.createdAt,
        })
        .from(memberships)
        .innerJoin(users, eq(users.id, memberships.userId))
        .where(eq(memberships.companyId, tenant.companyId))
        .orderBy(asc(users.email)),
    );
  }

  async addMember(
    tenant: TenantContext,
    auth: AuthContext,
    email: string,
    role: Role,
    meta: RequestMeta,
  ) {
    this.assertCanAssign(tenant, role);
    return this.db.tx({ companyId: tenant.companyId, userId: auth.userId }, async (tx) => {
      const [user] = await tx
        .select({ id: users.id })
        .from(users)
        .where(eq(users.email, email))
        .limit(1);
      if (!user) throw new AppException(ErrorCode.NOT_FOUND, 'No user with this email exists.');
      try {
        await this.license.assertCanAddSeat(tx, user.id);
        await tx.insert(memberships).values({ companyId: tenant.companyId, userId: user.id, role });
      } catch (err) {
        if (isUniqueViolation(err))
          throw new AppException(ErrorCode.CONFLICT, 'User is already a member.');
        throw err;
      }
      await this.audit.record(
        tx,
        {
          action: 'member.add',
          companyId: tenant.companyId,
          actorUserId: auth.userId,
          targetType: 'user',
          targetId: user.id,
          metadata: { role },
        },
        meta,
      );
      return { userId: user.id, role };
    });
  }

  async updateMember(
    tenant: TenantContext,
    auth: AuthContext,
    userId: string,
    role: Role,
    meta: RequestMeta,
  ) {
    this.assertCanAssign(tenant, role);
    return this.db.tx({ companyId: tenant.companyId, userId: auth.userId }, async (tx) => {
      const current = await this.requireMember(tx, tenant, userId);
      this.assertCanManage(tenant, current);
      if (current === Role.COMPANY_OWNER && role !== Role.COMPANY_OWNER)
        await this.assertNotLastOwner(tx, tenant.companyId);
      await tx
        .update(memberships)
        .set({ role, updatedAt: new Date() })
        .where(and(eq(memberships.companyId, tenant.companyId), eq(memberships.userId, userId)));
      await this.audit.record(
        tx,
        {
          action: 'member.update_role',
          companyId: tenant.companyId,
          actorUserId: auth.userId,
          targetType: 'user',
          targetId: userId,
          metadata: { from: current, to: role },
        },
        meta,
      );
      return { userId, role };
    });
  }

  async removeMember(
    tenant: TenantContext,
    auth: AuthContext,
    userId: string,
    meta: RequestMeta,
  ): Promise<void> {
    await this.db.tx({ companyId: tenant.companyId, userId: auth.userId }, async (tx) => {
      const current = await this.requireMember(tx, tenant, userId);
      if (userId !== auth.userId) this.assertCanManage(tenant, current);
      if (current === Role.COMPANY_OWNER) await this.assertNotLastOwner(tx, tenant.companyId);
      await tx
        .delete(memberships)
        .where(and(eq(memberships.companyId, tenant.companyId), eq(memberships.userId, userId)));
      await this.audit.record(
        tx,
        {
          action: 'member.remove',
          companyId: tenant.companyId,
          actorUserId: auth.userId,
          targetType: 'user',
          targetId: userId,
          metadata: { role: current },
        },
        meta,
      );
    });
  }

  private async requireMember(tx: Tx, tenant: TenantContext, userId: string): Promise<Role> {
    const [m] = await tx
      .select({ role: memberships.role })
      .from(memberships)
      .where(and(eq(memberships.companyId, tenant.companyId), eq(memberships.userId, userId)))
      .limit(1);
    if (!m) throw new AppException(ErrorCode.NOT_FOUND, 'Member not found.');
    return m.role as Role;
  }

  /** Privilege-escalation guard: actors may only assign roles at or below their own rank. */
  private assertCanAssign(tenant: TenantContext, role: Role): void {
    if (!tenant.role || ROLE_RANK[role] > ROLE_RANK[tenant.role]) {
      throw new AppException(
        ErrorCode.ROLE_ESCALATION_DENIED,
        'You cannot assign a role above your own.',
      );
    }
  }

  private assertCanManage(tenant: TenantContext, targetRole: Role): void {
    if (!tenant.role || ROLE_RANK[targetRole] > ROLE_RANK[tenant.role]) {
      throw new AppException(
        ErrorCode.ROLE_ESCALATION_DENIED,
        'You cannot manage a member ranked above you.',
      );
    }
  }

  private async assertNotLastOwner(tx: Tx, companyId: string): Promise<void> {
    const owners = await tx
      .select({ id: memberships.id })
      .from(memberships)
      .where(and(eq(memberships.companyId, companyId), eq(memberships.role, Role.COMPANY_OWNER)))
      .for('update');
    if (owners.length <= 1)
      throw new AppException(
        ErrorCode.LAST_OWNER_REQUIRED,
        'A company must keep at least one owner.',
      );
  }
}
