import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put } from '@nestjs/common';
import { ApiCookieAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import {
  crmConnectionCreateSchema,
  crmConnectionUpdateSchema,
  Permission,
  type CrmConnectionCreate,
  type CrmConnectionUpdate,
} from '@amos/shared';
import { ReqMeta, type RequestMeta } from '../common/http/request-meta.js';
import { ZodValidationPipe } from '../common/validation/zod-validation.pipe.js';
import {
  CurrentAuth,
  CurrentTenant,
  RequirePermission,
  type AuthContext,
  type TenantContext,
} from '../auth/auth.context.js';
import { CrmConnectionsService } from './crm-connections.service.js';

const uuidPipe = new ZodValidationPipe(z.uuid());

/** CRM connections (ADR-0033). Credentials are write-only: no route ever returns them. */
@ApiTags('crm')
@ApiCookieAuth()
@Controller({ path: 'companies/:companyId/crm/connections', version: '1' })
export class CrmConnectionsController {
  constructor(private readonly svc: CrmConnectionsService) {}

  @Get()
  @RequirePermission(Permission.CRM_READ)
  async list(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @ReqMeta() meta: RequestMeta,
  ) {
    return { data: await this.svc.list({ companyId: t.companyId, userId: a.userId, meta }) };
  }

  @Post()
  @RequirePermission(Permission.INTEGRATIONS_MANAGE)
  async create(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Body(new ZodValidationPipe(crmConnectionCreateSchema)) body: CrmConnectionCreate,
    @ReqMeta() meta: RequestMeta,
  ) {
    return {
      data: await this.svc.create({ companyId: t.companyId, userId: a.userId, meta }, body),
    };
  }

  @Put(':id')
  @RequirePermission(Permission.INTEGRATIONS_MANAGE)
  async update(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Param('id', uuidPipe) id: string,
    @Body(new ZodValidationPipe(crmConnectionUpdateSchema)) body: CrmConnectionUpdate,
    @ReqMeta() meta: RequestMeta,
  ) {
    return {
      data: await this.svc.update({ companyId: t.companyId, userId: a.userId, meta }, id, body),
    };
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermission(Permission.INTEGRATIONS_MANAGE)
  async remove(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Param('id', uuidPipe) id: string,
    @ReqMeta() meta: RequestMeta,
  ): Promise<void> {
    await this.svc.remove({ companyId: t.companyId, userId: a.userId, meta }, id);
  }

  @Post(':id/sync')
  @HttpCode(200)
  @RequirePermission(Permission.CRM_MANAGE)
  async sync(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Param('id', uuidPipe) id: string,
    @ReqMeta() meta: RequestMeta,
  ) {
    return {
      data: await this.svc.sync(
        { companyId: t.companyId, userId: a.userId, permissions: t.permissions, meta },
        id,
      ),
    };
  }
}
