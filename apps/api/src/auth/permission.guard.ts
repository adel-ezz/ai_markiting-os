import { CanActivate, ExecutionContext, Inject, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { and, eq } from 'drizzle-orm';
import { ErrorCode, Permission, ROLE_PERMISSIONS, uuidParam, type Role } from '@amos/shared';
import { AppException } from '../common/errors/app.exception.js';
import { Db } from '../database/db.service.js';
import { AuditService } from '../audit/audit.service.js';
import { requestMeta } from '../common/http/request-meta.js';
import { companies, memberships } from '../database/schema/index.js';
import { ENV, enforcePrivilegedMfa, requireEmailVerification, type Env } from '../config/env.js';
import type { AuthContext } from './auth.context.js';
import { IS_PUBLIC, REQUIRED_PERMISSION } from './auth.context.js';

/** Platform admins get read-only, audited visibility into tenants they are not members of. */
const PLATFORM_ADMIN_PERMISSIONS: readonly Permission[] = [
  Permission.COMPANY_READ,
  Permission.MEMBERS_READ,
  Permission.AUDIT_READ,
];

/**
 * Global tenant/RBAC guard. For any route with `:companyId`:
 *  - the caller must be a member (or platform admin, read-only),
 *  - the route MUST declare @RequirePermission (default deny), and the role must grant it.
 */
@Injectable()
export class PermissionGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly db: Db,
    private readonly audit: AuditService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  /**
   * Account-level preconditions for company data (PP-01, PP-03). Also used for company creation.
   * Members may still reach their own account routes (verify email, set up MFA) to comply.
   */
  static assertAccountReady(env: Env, auth: AuthContext): void {
    if (requireEmailVerification(env) && !auth.emailVerified)
      throw new AppException(
        ErrorCode.EMAIL_NOT_VERIFIED,
        'Confirm your email address before accessing company data.',
      );
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets)) return true;
    const req = context.switchToHttp().getRequest<Request>();
    const rawCompanyId = req.params['companyId'];
    if (rawCompanyId === undefined) return true;

    const auth = req.auth;
    if (!auth) throw new AppException(ErrorCode.UNAUTHENTICATED, 'Authentication required.');
    const parsed = uuidParam.safeParse(rawCompanyId);
    if (!parsed.success) throw new AppException(ErrorCode.VALIDATION_FAILED, 'Invalid company id.');
    const companyId = parsed.data;

    const required = this.reflector.getAllAndOverride<Permission | undefined>(
      REQUIRED_PERMISSION,
      targets,
    );
    if (!required) throw new AppException(ErrorCode.FORBIDDEN, 'Access denied.');

    if (
      auth.oauth &&
      (auth.oauth.companyId !== companyId ||
        !auth.oauth.resource.endsWith(`/companies/${companyId}/mcp`))
    )
      // Token audience (RFC 8707): a grant for one company's MCP endpoint is useless elsewhere.
      throw new AppException(ErrorCode.TENANT_ACCESS_DENIED, 'Token not valid for this company.');
    PermissionGuard.assertAccountReady(this.env, auth);
    const [membership] = await this.db.tx({ userId: auth.userId }, (tx) =>
      tx
        .select({ role: memberships.role, requireMfa: companies.requireMfa })
        .from(memberships)
        .innerJoin(companies, eq(companies.id, memberships.companyId))
        .where(and(eq(memberships.companyId, companyId), eq(memberships.userId, auth.userId)))
        .limit(1),
    );

    const role = (membership?.role ?? null) as Role | null;
    const permissions = role
      ? ROLE_PERMISSIONS[role]
      : auth.isPlatformAdmin && !auth.oauth
        ? PLATFORM_ADMIN_PERMISSIONS
        : null;
    if (!permissions)
      throw new AppException(
        ErrorCode.TENANT_ACCESS_DENIED,
        'You do not have access to this company.',
      );
    const privileged = role === 'company_owner' || (!role && auth.isPlatformAdmin);
    if (
      !auth.mfaEnabled &&
      (membership?.requireMfa === true || (privileged && enforcePrivilegedMfa(this.env)))
    )
      throw new AppException(
        ErrorCode.MFA_REQUIRED,
        'Set up two-factor authentication to access this company.',
      );
    if (!permissions.includes(required))
      throw new AppException(ErrorCode.FORBIDDEN, 'Your role does not allow this action.');

    if (!role) {
      // Cross-tenant access by a platform admin: recorded in the company's own audit trail so the
      // tenant can see who accessed its data. Fails the request if the record cannot be written.
      await this.db.tx({ companyId, userId: auth.userId }, (tx) =>
        this.audit
          .record(
            tx,
            {
              action: 'platform_admin.access',
              companyId,
              actorUserId: auth.userId,
              targetType: 'company',
              targetId: companyId,
              metadata: {
                method: req.method,
                route: req.route ? String((req.route as { path?: unknown }).path) : req.path,
                permission: required,
              },
            },
            requestMeta(req),
          )
          .then(() =>
            // Platform-level copy (PP-06) so cross-tenant reads are visible to platform alerting.
            this.audit.record(
              tx,
              {
                action: 'platform_admin.access',
                companyId: null,
                actorUserId: auth.userId,
                targetType: 'company',
                targetId: companyId,
                metadata: { permission: required },
              },
              requestMeta(req),
            ),
          ),
      );
    }

    req.tenant = { companyId, role, permissions };
    return true;
  }
}
