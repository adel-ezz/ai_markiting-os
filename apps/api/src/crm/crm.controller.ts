import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { ApiCookieAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import {
  conversionQuerySchema,
  crmSettingsSchema,
  leadCreateSchema,
  leadImportSchema,
  leadImportXlsxSchema,
  leadListQuerySchema,
  leadUpdateSchema,
  Permission,
  type ConversionQuery,
  type CrmSettingsInput,
  type LeadCreate,
  type LeadListQuery,
  type LeadUpdate,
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
import { CrmService, type CrmActor } from './crm.service.js';

const uuidPipe = new ZodValidationPipe(z.uuid());

@ApiTags('crm')
@ApiCookieAuth()
@Controller({ path: 'companies/:companyId/crm', version: '1' })
export class CrmController {
  constructor(private readonly crm: CrmService) {}

  private actor(t: TenantContext, a: AuthContext, meta: RequestMeta): CrmActor {
    return { companyId: t.companyId, userId: a.userId, permissions: t.permissions, meta };
  }

  @Get('leads')
  @RequirePermission(Permission.CRM_READ)
  async list(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Query(new ZodValidationPipe(leadListQuerySchema)) q: LeadListQuery,
    @ReqMeta() meta: RequestMeta,
  ) {
    return { data: await this.crm.list(this.actor(t, a, meta), q) };
  }

  @Post('leads')
  @RequirePermission(Permission.CRM_MANAGE)
  create(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Body(new ZodValidationPipe(leadCreateSchema)) body: LeadCreate,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.crm.create(this.actor(t, a, meta), body);
  }

  @Patch('leads/:id')
  @RequirePermission(Permission.CRM_MANAGE)
  update(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Param('id', uuidPipe) id: string,
    @Body(new ZodValidationPipe(leadUpdateSchema)) body: LeadUpdate,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.crm.update(this.actor(t, a, meta), id, body);
  }

  @Post('leads/:id/erase')
  @HttpCode(204)
  @RequirePermission(Permission.CRM_MANAGE)
  async erase(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Param('id', uuidPipe) id: string,
    @ReqMeta() meta: RequestMeta,
  ): Promise<void> {
    await this.crm.erase(this.actor(t, a, meta), id);
  }

  @Delete('leads/:id')
  @HttpCode(204)
  @RequirePermission(Permission.CRM_MANAGE)
  async remove(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Param('id', uuidPipe) id: string,
    @ReqMeta() meta: RequestMeta,
  ): Promise<void> {
    await this.crm.remove(this.actor(t, a, meta), id);
  }

  @Post('leads/import')
  @HttpCode(200)
  @RequirePermission(Permission.CRM_MANAGE)
  import(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Body(new ZodValidationPipe(leadImportSchema)) body: { csv: string },
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.crm.importCsv(this.actor(t, a, meta), body.csv);
  }

  /** Excel (.xlsx) upload: base64 in JSON, first sheet, same columns as the CSV import. */
  @Post('leads/import-xlsx')
  @HttpCode(200)
  @RequirePermission(Permission.CRM_MANAGE)
  importXlsx(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Body(new ZodValidationPipe(leadImportXlsxSchema)) body: { xlsx: string },
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.crm.importXlsx(this.actor(t, a, meta), body.xlsx);
  }

  @Post('sync')
  @HttpCode(200)
  @RequirePermission(Permission.CRM_MANAGE)
  sync(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.crm.syncMock(this.actor(t, a, meta));
  }

  @Get('conversion')
  @RequirePermission(Permission.CRM_READ)
  conversion(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Query(new ZodValidationPipe(conversionQuerySchema)) q: ConversionQuery,
  ) {
    return this.crm.conversion({ companyId: t.companyId, userId: a.userId }, q);
  }

  @Get('settings')
  @RequirePermission(Permission.CRM_READ)
  settings(@CurrentTenant() t: TenantContext, @CurrentAuth() a: AuthContext) {
    return this.crm.settings({ companyId: t.companyId, userId: a.userId });
  }

  @Put('settings')
  @RequirePermission(Permission.CRM_MANAGE)
  updateSettings(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Body(new ZodValidationPipe(crmSettingsSchema)) body: CrmSettingsInput,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.crm.updateSettings(this.actor(t, a, meta), body);
  }
}
