import { Controller, Get } from '@nestjs/common';
import { ApiCookieAuth, ApiTags } from '@nestjs/swagger';
import { Permission } from '@amos/shared';
import { ReqMeta, type RequestMeta } from '../common/http/request-meta.js';
import {
  CurrentAuth,
  CurrentTenant,
  RequirePermission,
  type AuthContext,
  type TenantContext,
} from '../auth/auth.context.js';
import { AiReadinessService } from './ai-readiness.service.js';

@ApiTags('ai')
@ApiCookieAuth()
@Controller({ path: 'companies/:companyId/ai/readiness', version: '1' })
export class AiReadinessController {
  constructor(private readonly readiness: AiReadinessService) {}

  @Get()
  @RequirePermission(Permission.AI_USE)
  get(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.readiness.readiness({
      companyId: t.companyId,
      userId: a.userId,
      permissions: t.permissions,
      meta,
    });
  }
}
