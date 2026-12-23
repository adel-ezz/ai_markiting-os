import { Body, Controller, Get, HttpCode, Param, Post, Put } from '@nestjs/common';
import { ApiCookieAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import {
  campaignCreateSchema,
  campaignUpdateSchema,
  campaignVersionSchema,
  emergencyStopSchema,
  Permission,
  spendControlsSchema,
  type CampaignCreate,
  type CampaignUpdate,
  type SpendControlsInput,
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
import { CampaignsService } from './campaigns.service.js';
import { SpendControlsService } from './spend-controls.service.js';
import { LicenseExempt } from '../licensing/license.guard.js';

const uuidPipe = new ZodValidationPipe(z.uuid());

@ApiTags('campaigns')
@ApiCookieAuth()
@Controller({ path: 'companies/:companyId', version: '1' })
export class CampaignsController {
  constructor(
    private readonly campaigns: CampaignsService,
    private readonly spend: SpendControlsService,
  ) {}

  private actor(t: TenantContext, a: AuthContext, meta: RequestMeta) {
    return { companyId: t.companyId, userId: a.userId, permissions: t.permissions, meta };
  }

  @Get('campaigns')
  @RequirePermission(Permission.CAMPAIGNS_READ)
  async list(@CurrentTenant() t: TenantContext, @CurrentAuth() a: AuthContext) {
    return { data: await this.campaigns.list({ companyId: t.companyId, userId: a.userId }) };
  }

  @Get('campaigns/:id')
  @RequirePermission(Permission.CAMPAIGNS_READ)
  get(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Param('id', uuidPipe) id: string,
  ) {
    return this.campaigns.get({ companyId: t.companyId, userId: a.userId }, id);
  }

  @Post('campaigns')
  @RequirePermission(Permission.CAMPAIGNS_MANAGE)
  create(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Body(new ZodValidationPipe(campaignCreateSchema)) body: CampaignCreate,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.campaigns.create(this.actor(t, a, meta), body);
  }

  @Put('campaigns/:id')
  @RequirePermission(Permission.CAMPAIGNS_MANAGE)
  update(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Param('id', uuidPipe) id: string,
    @Body(new ZodValidationPipe(campaignUpdateSchema)) body: CampaignUpdate,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.campaigns.update(this.actor(t, a, meta), id, body);
  }

  @Post('campaigns/:id/submit')
  @HttpCode(200)
  @RequirePermission(Permission.CAMPAIGNS_MANAGE)
  submit(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Param('id', uuidPipe) id: string,
    @Body(new ZodValidationPipe(campaignVersionSchema)) body: { version: number },
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.campaigns.submit(this.actor(t, a, meta), id, body.version);
  }

  @Post('campaigns/:id/withdraw')
  @HttpCode(200)
  @RequirePermission(Permission.CAMPAIGNS_MANAGE)
  withdraw(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Param('id', uuidPipe) id: string,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.campaigns.withdraw(this.actor(t, a, meta), id);
  }

  @LicenseExempt()
  @Post('campaigns/:id/pause')
  @HttpCode(200)
  @RequirePermission(Permission.CAMPAIGNS_MANAGE)
  pause(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Param('id', uuidPipe) id: string,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.campaigns.stop(this.actor(t, a, meta), id, 'paused');
  }

  @Post('campaigns/:id/end')
  @HttpCode(200)
  @RequirePermission(Permission.CAMPAIGNS_MANAGE)
  end(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Param('id', uuidPipe) id: string,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.campaigns.stop(this.actor(t, a, meta), id, 'completed');
  }

  @Post('campaigns/:id/archive')
  @HttpCode(200)
  @RequirePermission(Permission.CAMPAIGNS_MANAGE)
  archive(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Param('id', uuidPipe) id: string,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.campaigns.archive(this.actor(t, a, meta), id);
  }

  @Get('spend-controls')
  @RequirePermission(Permission.CAMPAIGNS_READ)
  controls(@CurrentTenant() t: TenantContext, @CurrentAuth() a: AuthContext) {
    return this.spend.view({ companyId: t.companyId, userId: a.userId });
  }

  @Put('spend-controls')
  @RequirePermission(Permission.SPEND_APPROVE)
  setControls(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Body(new ZodValidationPipe(spendControlsSchema)) body: SpendControlsInput,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.spend.update(this.actor(t, a, meta), body);
  }

  @LicenseExempt()
  @Post('spend-controls/emergency-stop')
  @HttpCode(200)
  @RequirePermission(Permission.EMERGENCY_STOP)
  emergencyStop(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Body(new ZodValidationPipe(emergencyStopSchema)) body: { reason: string },
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.spend.setEmergencyStop(this.actor(t, a, meta), true, body.reason);
  }

  /** Clearing the stop needs spend authority as well; it never resumes campaigns by itself. */
  @Post('spend-controls/emergency-stop/clear')
  @HttpCode(200)
  @RequirePermission(Permission.SPEND_APPROVE)
  clearStop(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.spend.setEmergencyStop(this.actor(t, a, meta), false);
  }
}
