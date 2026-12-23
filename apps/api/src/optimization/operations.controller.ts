import { Controller, Get, Param, Post } from '@nestjs/common';
import { ApiCookieAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { Permission } from '@amos/shared';
import { ReqMeta, type RequestMeta } from '../common/http/request-meta.js';
import { ZodValidationPipe } from '../common/validation/zod-validation.pipe.js';
import {
  CurrentAuth,
  CurrentTenant,
  RequirePermission,
  type AuthContext,
  type TenantContext,
} from '../auth/auth.context.js';
import { OperationsService } from './operations.service.js';

/**
 * Autonomous operations (ADR-0035): monitoring signals and daily action plans. Reading needs
 * campaigns:read; storing a plan (and scheduling daily monitoring) needs optimization:manage.
 * Nothing here changes an ad account; rollback of applied changes lives under integrations.
 */
@ApiTags('operations')
@ApiCookieAuth()
@Controller({ path: 'companies/:companyId/operations', version: '1' })
export class OperationsController {
  constructor(private readonly svc: OperationsService) {}

  @Get('preview')
  @RequirePermission(Permission.CAMPAIGNS_READ)
  async preview(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @ReqMeta() meta: RequestMeta,
  ) {
    return { data: await this.svc.preview({ companyId: t.companyId, userId: a.userId, meta }) };
  }

  @Post('plans')
  @RequirePermission(Permission.OPTIMIZATION_MANAGE)
  async run(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @ReqMeta() meta: RequestMeta,
  ) {
    return {
      data: await this.svc.run({ companyId: t.companyId, userId: a.userId, meta }, 'manual'),
    };
  }

  @Get('plans')
  @RequirePermission(Permission.CAMPAIGNS_READ)
  async plans(@CurrentTenant() t: TenantContext, @CurrentAuth() a: AuthContext) {
    return { data: await this.svc.plans({ companyId: t.companyId, userId: a.userId }) };
  }

  @Get('plans/:id')
  @RequirePermission(Permission.CAMPAIGNS_READ)
  async plan(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Param('id', new ZodValidationPipe(z.uuid())) id: string,
  ) {
    return { data: await this.svc.plan({ companyId: t.companyId, userId: a.userId }, id) };
  }
}
