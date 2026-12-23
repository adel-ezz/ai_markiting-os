import { Body, Controller, Get, Param, Post } from '@nestjs/common';
import { ApiCookieAuth, ApiTags } from '@nestjs/swagger';
import {
  composeCreativeSchema,
  copyGenerateSchema,
  imageGenerateSchema,
  Permission,
  qcReviewSchema,
  uuidParam,
  type ComposeCreativeRequest,
  type QcReviewRequest,
  type CopyGenerateRequest,
  type ImageGenerateRequest,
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
import { CreativeQcService } from './creative-qc.service.js';
import { CreativeService } from './creative.service.js';
import { ImageProviderRegistry } from './providers/image-provider.registry.js';

@ApiTags('creative')
@ApiCookieAuth()
@Controller({ path: 'companies/:companyId/creative', version: '1' })
export class CreativeController {
  constructor(
    private readonly creative: CreativeService,
    private readonly images: ImageProviderRegistry,
    private readonly qc: CreativeQcService,
  ) {}

  @Get('image-providers')
  @RequirePermission(Permission.COMPANY_READ)
  providers() {
    return { data: this.images.list() };
  }

  @Post('copy/generate')
  @RequirePermission(Permission.CONTENT_MANAGE)
  copy(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Body(new ZodValidationPipe(copyGenerateSchema)) body: CopyGenerateRequest,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.creative.generateCopy(
      { companyId: t.companyId, userId: a.userId, permissions: t.permissions, meta },
      body,
    );
  }

  @Post('images/generate')
  @RequirePermission(Permission.CONTENT_MANAGE)
  generateImages(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Body(new ZodValidationPipe(imageGenerateSchema)) body: ImageGenerateRequest,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.creative.generateImages(
      { companyId: t.companyId, userId: a.userId, permissions: t.permissions, meta },
      body,
    );
  }

  @Post('creatives/compose')
  @RequirePermission(Permission.CONTENT_MANAGE)
  compose(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Body(new ZodValidationPipe(composeCreativeSchema)) body: ComposeCreativeRequest,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.creative.compose(
      { companyId: t.companyId, userId: a.userId, permissions: t.permissions, meta },
      body,
    );
  }

  @Post('creatives/:id/qc')
  @RequirePermission(Permission.CONTENT_APPROVE)
  runQc(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Param('id', new ZodValidationPipe(uuidParam)) id: string,
    @Body(new ZodValidationPipe(qcReviewSchema)) body: QcReviewRequest,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.qc.review(
      { companyId: t.companyId, userId: a.userId, permissions: t.permissions, meta },
      id,
      body,
    );
  }

  @Get('creatives/:id/qc')
  @RequirePermission(Permission.COMPANY_READ)
  async latestQc(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Param('id', new ZodValidationPipe(uuidParam)) id: string,
  ) {
    return {
      data: await this.qc.latest(
        { companyId: t.companyId, userId: a.userId, permissions: t.permissions },
        id,
      ),
    };
  }
}
