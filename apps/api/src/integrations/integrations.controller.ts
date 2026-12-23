import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  Post,
  Put,
  Query,
  Res,
} from '@nestjs/common';
import { ApiCookieAuth, ApiExcludeEndpoint, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { z } from 'zod';
import {
  AD_PLATFORMS,
  adActionSchema,
  adAppInputSchema,
  adCreateSchema,
  adSetCreateSchema,
  connectionSettingsSchema,
  accountLimitsSchema,
  type AccountLimits,
  type AdAppInput,
  type AdCreate,
  type AdSetCreate,
  type ConnectionSettings,
  ErrorCode,
  insightsQuerySchema,
  insightsRangeSchema,
  Permission,
  type AdAction,
  type AdPlatform,
  type InsightsRange,
} from '@amos/shared';
import { AppException } from '../common/errors/app.exception.js';
import { ReqMeta, type RequestMeta } from '../common/http/request-meta.js';
import { ZodValidationPipe } from '../common/validation/zod-validation.pipe.js';
import {
  CurrentAuth,
  CurrentTenant,
  RequirePermission,
  type AuthContext,
  type TenantContext,
} from '../auth/auth.context.js';
import { AdPlatformRegistry } from './adapters/ad-platform.registry.js';
import { IntegrationsService } from './integrations.service.js';
import { AdAppsService } from './ad-apps.service.js';
import { ENV, type Env } from '../config/env.js';
import { AdminService } from '../governance/admin.service.js';

const platformPipe = new ZodValidationPipe(z.enum(AD_PLATFORMS));
const uuidPipe = new ZodValidationPipe(z.uuid());
const callbackQuery = z.object({
  state: z.string().max(200).optional(),
  code: z.string().max(500).optional(),
  error: z.string().max(100).optional(),
});

/** Browser-facing OAuth endpoints (session-authenticated, no :companyId in the path). */
@ApiTags('integrations')
@ApiCookieAuth()
@Controller({ path: 'integrations', version: '1' })
export class OAuthController {
  constructor(
    private readonly integrations: IntegrationsService,
    private readonly registry: AdPlatformRegistry,
  ) {}

  @Get('oauth/callback')
  @ApiExcludeEndpoint()
  async callback(
    @CurrentAuth() a: AuthContext,
    @Query(new ZodValidationPipe(callbackQuery)) q: z.infer<typeof callbackQuery>,
    @ReqMeta() meta: RequestMeta,
    @Res() res: Response,
  ): Promise<void> {
    const out = await this.integrations.complete(a.userId, meta, q);
    const base = this.registry.appBaseUrl;
    const target = out.companyId
      ? `${base}/#/c/${out.companyId}/integrations/${out.result}`
      : `${base}/#/`;
    res.redirect(302, target);
  }

  /**
   * MOCK ONLY: stands in for a platform's consent screen. Approves immediately (or denies with
   * `deny=1`) and redirects to the registered callback with a single-use code.
   */
  @Get('mock-oauth/authorize')
  @ApiExcludeEndpoint()
  mockAuthorize(
    @Query(
      new ZodValidationPipe(
        z.object({
          platform: z.enum(AD_PLATFORMS),
          response_type: z.literal('code'),
          state: z.string().min(1).max(200),
          code_challenge: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
          code_challenge_method: z.literal('S256'),
          redirect_uri: z.string().max(500),
          deny: z.literal('1').optional(),
        }),
      ),
    )
    q: {
      platform: AdPlatform;
      state: string;
      code_challenge: string;
      redirect_uri: string;
      deny?: '1' | undefined;
    },
    @Res() res: Response,
  ): void {
    // Exact match only: never redirect a code to an attacker-supplied URI (open redirect / code theft).
    if (q.redirect_uri !== this.registry.redirectUri)
      throw new AppException(ErrorCode.VALIDATION_FAILED, 'redirect_uri is not registered.');
    const u = new URL(q.redirect_uri);
    u.searchParams.set('state', q.state);
    if (q.deny) u.searchParams.set('error', 'access_denied');
    else
      u.searchParams.set(
        'code',
        this.registry.mockServer.issueCode({
          platform: q.platform,
          challenge: q.code_challenge,
          redirectUri: q.redirect_uri,
        }),
      );
    res.redirect(302, u.toString());
  }
}

@ApiTags('integrations')
@ApiCookieAuth()
@Controller({ path: 'companies/:companyId/integrations', version: '1' })
export class IntegrationsController {
  constructor(private readonly integrations: IntegrationsService) {}

  private actor(t: TenantContext, a: AuthContext, meta: RequestMeta) {
    return { companyId: t.companyId, userId: a.userId, permissions: t.permissions, meta };
  }

  @Get('platforms')
  @RequirePermission(Permission.COMPANY_READ)
  async platforms() {
    return { data: await this.integrations.platforms() };
  }

  @Get('connections')
  @RequirePermission(Permission.COMPANY_READ)
  async connections(@CurrentTenant() t: TenantContext, @CurrentAuth() a: AuthContext) {
    return { data: await this.integrations.list({ companyId: t.companyId, userId: a.userId }) };
  }

  @Post(':platform/connect')
  @HttpCode(200)
  @RequirePermission(Permission.INTEGRATIONS_MANAGE)
  connect(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Param('platform', platformPipe) platform: AdPlatform,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.integrations.start(this.actor(t, a, meta), platform);
  }

  @Delete('connections/:id')
  @HttpCode(204)
  @RequirePermission(Permission.INTEGRATIONS_MANAGE)
  async disconnect(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Param('id', uuidPipe) id: string,
    @ReqMeta() meta: RequestMeta,
  ): Promise<void> {
    await this.integrations.disconnect(this.actor(t, a, meta), id);
  }

  @Post('connections/:id/sync')
  @HttpCode(200)
  @RequirePermission(Permission.INTEGRATIONS_MANAGE)
  sync(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Param('id', uuidPipe) id: string,
    @Body(new ZodValidationPipe(insightsRangeSchema)) range: InsightsRange,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.integrations.sync(this.actor(t, a, meta), id, range);
  }

  @Get('insights')
  @RequirePermission(Permission.ANALYTICS_READ)
  async insights(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Query(new ZodValidationPipe(insightsQuerySchema)) q: z.infer<typeof insightsQuerySchema>,
  ) {
    if (!insightsRangeSchema.safeParse({ from: q.from, to: q.to }).success)
      throw new AppException(ErrorCode.VALIDATION_FAILED, 'Invalid date range (max 93 days).');
    return {
      data: await this.integrations.insights({ companyId: t.companyId, userId: a.userId }, q),
    };
  }

  @Post('connections/:id/actions')
  @HttpCode(202)
  @RequirePermission(Permission.CAMPAIGNS_MANAGE)
  action(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Param('id', uuidPipe) id: string,
    @Body(new ZodValidationPipe(adActionSchema)) body: AdAction,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.integrations.requestAction(this.actor(t, a, meta), id, body);
  }

  /** Applied platform changes with their recorded prior state (Phase 22, ADR-0035). */
  @Get('changes')
  @RequirePermission(Permission.CAMPAIGNS_READ)
  async changes(@CurrentTenant() t: TenantContext, @CurrentAuth() a: AuthContext) {
    return {
      data: await this.integrations.changes({ companyId: t.companyId, userId: a.userId }),
    };
  }

  /** Requests the reverse of an applied change as a normal approval. */
  @Post('changes/:id/rollback')
  @HttpCode(202)
  @RequirePermission(Permission.CAMPAIGNS_MANAGE)
  rollback(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Param('id', uuidPipe) id: string,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.integrations.rollback(this.actor(t, a, meta), id);
  }

  @Get('connections/:id/structure')
  @RequirePermission(Permission.ANALYTICS_READ)
  async structure(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Param('id', uuidPipe) id: string,
  ) {
    return {
      data: await this.integrations.structure({ companyId: t.companyId, userId: a.userId }, id),
    };
  }

  @Put('connections/:id/settings')
  @RequirePermission(Permission.INTEGRATIONS_MANAGE)
  settings(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Param('id', uuidPipe) id: string,
    @Body(new ZodValidationPipe(connectionSettingsSchema)) body: ConnectionSettings,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.integrations.updateSettings(this.actor(t, a, meta), id, body);
  }

  @Put('connections/:id/limits')
  @RequirePermission(Permission.SPEND_APPROVE)
  limits(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Param('id', uuidPipe) id: string,
    @Body(new ZodValidationPipe(accountLimitsSchema)) body: AccountLimits,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.integrations.setLimits(this.actor(t, a, meta), id, body);
  }

  @Post('connections/:id/ad-sets')
  @HttpCode(202)
  @RequirePermission(Permission.CAMPAIGNS_MANAGE)
  createAdSet(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Param('id', uuidPipe) id: string,
    @Body(new ZodValidationPipe(adSetCreateSchema)) body: AdSetCreate,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.integrations.requestAdSet(this.actor(t, a, meta), id, body);
  }

  @Post('connections/:id/ads')
  @HttpCode(202)
  @RequirePermission(Permission.CAMPAIGNS_MANAGE)
  createAd(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Param('id', uuidPipe) id: string,
    @Body(new ZodValidationPipe(adCreateSchema)) body: AdCreate,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.integrations.requestAd(this.actor(t, a, meta), id, body);
  }

  @Post('connections/:id/leads/sync')
  @HttpCode(200)
  @RequirePermission(Permission.INTEGRATIONS_MANAGE)
  syncLeads(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Param('id', uuidPipe) id: string,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.integrations.syncLeads(this.actor(t, a, meta), id);
  }

  /** Snapchat only: a signed webhook that receives lead-form submissions (ADR-0032). */
  @Post('connections/:id/lead-hook')
  @RequirePermission(Permission.INTEGRATIONS_MANAGE)
  async leadHook(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Param('id', uuidPipe) id: string,
    @ReqMeta() meta: RequestMeta,
  ) {
    return { data: await this.integrations.createLeadHook(this.actor(t, a, meta), id) };
  }
}

/** Developer-app credentials of the live adapters: platform administrators only (ADR-0028). */
@ApiTags('admin')
@ApiCookieAuth()
@Controller({ path: 'admin/ad-apps', version: '1' })
export class AdAppsController {
  constructor(
    @Inject(ENV) private readonly env: Env,
    private readonly apps: AdAppsService,
  ) {}

  @Get()
  async list(@CurrentAuth() a: AuthContext) {
    AdminService.assertAdmin(this.env, a);
    return { data: await this.apps.list() };
  }

  @Put(':platform')
  upsert(
    @CurrentAuth() a: AuthContext,
    @Param('platform', platformPipe) platform: AdPlatform,
    @Body(new ZodValidationPipe(adAppInputSchema)) body: AdAppInput,
    @ReqMeta() meta: RequestMeta,
  ) {
    AdminService.assertAdmin(this.env, a);
    return this.apps.upsert({ userId: a.userId, meta }, platform, body);
  }
}
