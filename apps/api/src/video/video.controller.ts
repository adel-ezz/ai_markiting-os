import { Body, Controller, Get, Header, Param, Post } from '@nestjs/common';
import { ApiCookieAuth, ApiTags } from '@nestjs/swagger';
import {
  Permission,
  uuidParam,
  videoGenerateSchema,
  type VideoGenerateRequest,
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
import { VideoProviderRegistry } from './providers/video-provider.registry.js';
import { VideoService } from './video.service.js';

@ApiTags('video')
@ApiCookieAuth()
@Controller({ path: 'companies/:companyId/video', version: '1' })
export class VideoController {
  constructor(
    private readonly video: VideoService,
    private readonly providers: VideoProviderRegistry,
  ) {}

  @Get('providers')
  @RequirePermission(Permission.COMPANY_READ)
  list() {
    return { data: this.providers.list() };
  }

  @Post('generate')
  @RequirePermission(Permission.CONTENT_MANAGE)
  generate(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Body(new ZodValidationPipe(videoGenerateSchema)) body: VideoGenerateRequest,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.video.generate(
      { companyId: t.companyId, userId: a.userId, permissions: t.permissions, meta },
      body,
    );
  }

  @Get('projects/:id/subtitles.vtt')
  @RequirePermission(Permission.COMPANY_READ)
  @Header('Content-Type', 'text/vtt; charset=utf-8')
  @Header('X-Content-Type-Options', 'nosniff')
  @Header('Content-Disposition', 'attachment; filename="subtitles.vtt"')
  vtt(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Param('id', new ZodValidationPipe(uuidParam)) id: string,
  ) {
    return this.video.subtitles(
      { companyId: t.companyId, userId: a.userId, permissions: t.permissions },
      id,
      'vtt',
    );
  }

  @Get('projects/:id/subtitles.srt')
  @RequirePermission(Permission.COMPANY_READ)
  @Header('Content-Type', 'application/x-subrip; charset=utf-8')
  @Header('X-Content-Type-Options', 'nosniff')
  @Header('Content-Disposition', 'attachment; filename="subtitles.srt"')
  srt(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Param('id', new ZodValidationPipe(uuidParam)) id: string,
  ) {
    return this.video.subtitles(
      { companyId: t.companyId, userId: a.userId, permissions: t.permissions },
      id,
      'srt',
    );
  }
}
