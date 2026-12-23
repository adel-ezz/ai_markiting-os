import { Body, Controller, Delete, Get, HttpCode, Param, Post } from '@nestjs/common';
import { ApiCookieAuth, ApiTags } from '@nestjs/swagger';
import { createSecretSchema, Permission, uuidParam, type CreateSecretRequest } from '@amos/shared';
import { ReqMeta, type RequestMeta } from '../common/http/request-meta.js';
import { ZodValidationPipe } from '../common/validation/zod-validation.pipe.js';
import {
  CurrentAuth,
  CurrentTenant,
  RequirePermission,
  type AuthContext,
  type TenantContext,
} from '../auth/auth.context.js';
import { SecretsService } from './secrets.service.js';

@ApiTags('secrets')
@ApiCookieAuth()
@Controller({ path: 'companies/:companyId/secrets', version: '1' })
export class SecretsController {
  constructor(private readonly secrets: SecretsService) {}

  @Post()
  @RequirePermission(Permission.SECRETS_MANAGE)
  create(
    @CurrentTenant() tenant: TenantContext,
    @CurrentAuth() auth: AuthContext,
    @Body(new ZodValidationPipe(createSecretSchema)) body: CreateSecretRequest,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.secrets.create(tenant, auth, body, meta);
  }

  @Get()
  @RequirePermission(Permission.SECRETS_READ)
  async list(@CurrentTenant() tenant: TenantContext, @CurrentAuth() auth: AuthContext) {
    return { data: await this.secrets.list(tenant, auth) };
  }

  @Delete(':secretId')
  @HttpCode(204)
  @RequirePermission(Permission.SECRETS_MANAGE)
  async remove(
    @CurrentTenant() tenant: TenantContext,
    @CurrentAuth() auth: AuthContext,
    @Param('secretId', new ZodValidationPipe(uuidParam)) secretId: string,
    @ReqMeta() meta: RequestMeta,
  ) {
    await this.secrets.delete(tenant, auth, secretId, meta);
  }
}
