import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put } from '@nestjs/common';
import { ApiCookieAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { eq } from 'drizzle-orm';
import {
  ErrorCode,
  Permission,
  companySecuritySchema,
  invitationAcceptSchema,
  invitationCreateSchema,
  uuidParam,
  type CompanySecurity,
  type InvitationCreate,
} from '@amos/shared';
import { AppException } from '../common/errors/app.exception.js';
import { ReqMeta, type RequestMeta } from '../common/http/request-meta.js';
import { ZodValidationPipe } from '../common/validation/zod-validation.pipe.js';
import { AuditService } from '../audit/audit.service.js';
import { Db } from '../database/db.service.js';
import { companies } from '../database/schema/index.js';
import {
  CurrentAuth,
  CurrentTenant,
  Public,
  RequirePermission,
  type AuthContext,
  type TenantContext,
} from '../auth/auth.context.js';
import { InvitationsService } from './invitations.service.js';

const throttle = {
  default: { limit: () => Number(process.env['AUTH_RATE_LIMIT_MAX'] ?? 10), ttl: 60_000 },
};

@ApiTags('companies')
@ApiCookieAuth()
@Controller({ version: '1' })
export class InvitationsController {
  constructor(
    private readonly invitations: InvitationsService,
    private readonly db: Db,
    private readonly audit: AuditService,
  ) {}

  @Get('companies/:companyId/invitations')
  @RequirePermission(Permission.MEMBERS_READ)
  async list(@CurrentTenant() t: TenantContext, @CurrentAuth() a: AuthContext) {
    return { data: await this.invitations.list(t, a) };
  }

  @Post('companies/:companyId/invitations')
  @RequirePermission(Permission.MEMBERS_MANAGE)
  create(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Body(new ZodValidationPipe(invitationCreateSchema)) body: InvitationCreate,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.invitations.create(t, a, body, meta);
  }

  @Delete('companies/:companyId/invitations/:id')
  @HttpCode(204)
  @RequirePermission(Permission.MEMBERS_MANAGE)
  async revoke(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Param('id', new ZodValidationPipe(uuidParam)) id: string,
    @ReqMeta() meta: RequestMeta,
  ): Promise<void> {
    await this.invitations.revoke(t, a, id, meta);
  }

  /** Token in the body (not the URL) so it never lands in access logs. */
  @Public()
  @Throttle(throttle)
  @Post('invitations/preview')
  @HttpCode(200)
  preview(@Body(new ZodValidationPipe(invitationAcceptSchema)) body: { token: string }) {
    return this.invitations.preview(body.token);
  }

  @Throttle(throttle)
  @Post('invitations/accept')
  @HttpCode(200)
  accept(
    @CurrentAuth() a: AuthContext,
    @Body(new ZodValidationPipe(invitationAcceptSchema)) body: { token: string },
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.invitations.accept(a, body.token, meta);
  }

  @Get('companies/:companyId/security')
  @RequirePermission(Permission.COMPANY_READ)
  async security(@CurrentTenant() t: TenantContext, @CurrentAuth() a: AuthContext) {
    const [row] = await this.db.tx({ companyId: t.companyId, userId: a.userId }, (tx) =>
      tx
        .select({ requireMfa: companies.requireMfa })
        .from(companies)
        .where(eq(companies.id, t.companyId)),
    );
    return { requireMfa: row?.requireMfa ?? false };
  }

  /** PP-01: require MFA for every member. The actor must use MFA first (no self-lockout). */
  @Put('companies/:companyId/security')
  @RequirePermission(Permission.COMPANY_UPDATE)
  async updateSecurity(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Body(new ZodValidationPipe(companySecuritySchema)) body: CompanySecurity,
    @ReqMeta() meta: RequestMeta,
  ): Promise<CompanySecurity> {
    if (body.requireMfa && !a.mfaEnabled)
      throw new AppException(
        ErrorCode.MFA_REQUIRED,
        'Turn on two-factor authentication for your own account first.',
      );
    await this.db.tx({ companyId: t.companyId, userId: a.userId }, async (tx) => {
      await tx
        .update(companies)
        .set({ requireMfa: body.requireMfa, updatedAt: new Date() })
        .where(eq(companies.id, t.companyId));
      await this.audit.record(
        tx,
        {
          action: 'company.security_update',
          companyId: t.companyId,
          actorUserId: a.userId,
          targetType: 'company',
          targetId: t.companyId,
          metadata: { requireMfa: body.requireMfa },
        },
        meta,
      );
    });
    return body;
  }
}
