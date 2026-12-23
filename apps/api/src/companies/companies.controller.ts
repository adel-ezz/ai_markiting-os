import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiCookieAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import {
  addMemberSchema,
  createCompanySchema,
  deleteCompanySchema,
  ErrorCode,
  paginationSchema,
  Permission,
  updateCompanySchema,
  updateMemberSchema,
  uuidParam,
  type CreateCompanyRequest,
} from '@amos/shared';
import { AppException } from '../common/errors/app.exception.js';
import { ReqMeta, type RequestMeta } from '../common/http/request-meta.js';
import { ZodValidationPipe } from '../common/validation/zod-validation.pipe.js';
import { AuditService } from '../audit/audit.service.js';
import { Db } from '../database/db.service.js';
import {
  CurrentAuth,
  CurrentTenant,
  RequirePermission,
  type AuthContext,
  type TenantContext,
} from '../auth/auth.context.js';
import { ENV, type Env } from '../config/env.js';
import { PermissionGuard } from '../auth/permission.guard.js';
import { CompaniesService } from './companies.service.js';

const auditQuery = paginationSchema.extend({
  cursor: z.coerce.number().int().positive().optional(),
});

@ApiTags('companies')
@ApiCookieAuth()
@Controller({ path: 'companies', version: '1' })
export class CompaniesController {
  constructor(
    private readonly companies: CompaniesService,
    private readonly audit: AuditService,
    private readonly db: Db,
    @Inject(ENV) private readonly env: Env,
  ) {}

  @Post()
  create(
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(createCompanySchema)) body: CreateCompanyRequest,
    @ReqMeta() meta: RequestMeta,
  ) {
    PermissionGuard.assertAccountReady(this.env, auth);
    return this.companies.create(auth, body, meta);
  }

  @Get()
  async list(@CurrentAuth() auth: AuthContext) {
    return { data: await this.companies.listForUser(auth) };
  }

  @Get(':companyId')
  @RequirePermission(Permission.COMPANY_READ)
  get(@CurrentTenant() tenant: TenantContext, @CurrentAuth() auth: AuthContext) {
    return this.companies.get(tenant, auth);
  }

  @Patch(':companyId')
  @RequirePermission(Permission.COMPANY_UPDATE)
  update(
    @CurrentTenant() tenant: TenantContext,
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(updateCompanySchema)) body: z.infer<typeof updateCompanySchema>,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.companies.update(tenant, auth, body, meta);
  }

  @Delete(':companyId')
  @HttpCode(204)
  @RequirePermission(Permission.COMPANY_DELETE)
  async remove(
    @CurrentTenant() tenant: TenantContext,
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(deleteCompanySchema)) body: z.infer<typeof deleteCompanySchema>,
    @ReqMeta() meta: RequestMeta,
  ) {
    await this.companies.delete(tenant, auth, body.confirmSlug, meta);
  }

  @Get(':companyId/members')
  @RequirePermission(Permission.MEMBERS_READ)
  async members(@CurrentTenant() tenant: TenantContext, @CurrentAuth() auth: AuthContext) {
    return { data: await this.companies.listMembers(tenant, auth) };
  }

  @Post(':companyId/members')
  @RequirePermission(Permission.MEMBERS_MANAGE)
  addMember(
    @CurrentTenant() tenant: TenantContext,
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(addMemberSchema)) body: z.infer<typeof addMemberSchema>,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.companies.addMember(tenant, auth, body.email, body.role, meta);
  }

  @Patch(':companyId/members/:userId')
  @RequirePermission(Permission.MEMBERS_MANAGE)
  updateMember(
    @CurrentTenant() tenant: TenantContext,
    @CurrentAuth() auth: AuthContext,
    @Param('userId', new ZodValidationPipe(uuidParam)) userId: string,
    @Body(new ZodValidationPipe(updateMemberSchema)) body: z.infer<typeof updateMemberSchema>,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.companies.updateMember(tenant, auth, userId, body.role, meta);
  }

  /** Members with members:manage may remove others; any member may remove themselves via this route. */
  @Delete(':companyId/members/:userId')
  @HttpCode(204)
  @RequirePermission(Permission.COMPANY_READ)
  async removeMember(
    @CurrentTenant() tenant: TenantContext,
    @CurrentAuth() auth: AuthContext,
    @Param('userId', new ZodValidationPipe(uuidParam)) userId: string,
    @ReqMeta() meta: RequestMeta,
  ) {
    if (userId !== auth.userId && !tenant.permissions.includes(Permission.MEMBERS_MANAGE)) {
      throw new AppException(ErrorCode.FORBIDDEN, 'Your role does not allow this action.');
    }
    await this.companies.removeMember(tenant, auth, userId, meta);
  }

  @Get(':companyId/audit-events')
  @RequirePermission(Permission.AUDIT_READ)
  auditEvents(
    @CurrentTenant() tenant: TenantContext,
    @CurrentAuth() auth: AuthContext,
    @Query(new ZodValidationPipe(auditQuery)) q: z.infer<typeof auditQuery>,
  ) {
    return this.db.tx({ companyId: tenant.companyId, userId: auth.userId }, (tx) =>
      this.audit.list(tx, tenant.companyId, q.limit, q.cursor),
    );
  }
}
