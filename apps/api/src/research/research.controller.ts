import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { ApiCookieAuth, ApiTags } from '@nestjs/swagger';
import {
  Permission,
  researchFetchSchema,
  researchGenerateSchema,
  type ResearchFetchRequest,
  type ResearchGenerateRequest,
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
import { ResearchService } from './research.service.js';

@ApiTags('research')
@ApiCookieAuth()
@Controller({ path: 'companies/:companyId/research', version: '1' })
export class ResearchController {
  constructor(private readonly research: ResearchService) {}

  @Post('fetch')
  @HttpCode(200)
  @RequirePermission(Permission.RESEARCH_MANAGE)
  fetch(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Body(new ZodValidationPipe(researchFetchSchema)) body: ResearchFetchRequest,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.research.fetch(
      { companyId: t.companyId, userId: a.userId, permissions: t.permissions, meta },
      body,
    );
  }

  @Post('reports/generate')
  @RequirePermission(Permission.RESEARCH_MANAGE)
  generate(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Body(new ZodValidationPipe(researchGenerateSchema)) body: ResearchGenerateRequest,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.research.generateReport(
      { companyId: t.companyId, userId: a.userId, permissions: t.permissions, meta },
      body,
    );
  }
}
