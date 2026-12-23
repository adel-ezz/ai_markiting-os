import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { ApiCookieAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import {
  advisorRequestSchema,
  type AdvisorRequest,
  experimentCreateSchema,
  experimentDecisionSchema,
  optimizationSettingsSchema,
  Permission,
  playbookImportSchema,
  playbookRuleSchema,
  playbookRuleUpdateSchema,
  RECOMMENDATION_STATUSES,
  recommendationAcceptSchema,
  recommendationDismissSchema,
  recommendationFeedbackSchema,
  type ExperimentCreate,
  type OptimizationSettingsInput,
  type PlaybookRuleInput,
  type RecommendationAccept,
  type RecommendationFeedback,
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
import { OptimizationService, type OptActor } from './optimization.service.js';
import { AdvisorService } from './advisor.service.js';
import { MediaBuyingService } from './media-buying.service.js';

const daysQuery = z.strictObject({ days: z.coerce.number().int().min(7).max(90).default(14) });

const uuidPipe = new ZodValidationPipe(z.uuid());
const statusQuery = z.strictObject({ status: z.enum(RECOMMENDATION_STATUSES).optional() });

@ApiTags('optimization')
@ApiCookieAuth()
@Controller({ path: 'companies/:companyId/optimization', version: '1' })
export class OptimizationController {
  constructor(
    private readonly opt: OptimizationService,
    private readonly advisor: AdvisorService,
    private readonly mediaBuying: MediaBuyingService,
  ) {}

  @Get('media-buying')
  @RequirePermission(Permission.CAMPAIGNS_READ)
  analyzeMediaBuying(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Query(new ZodValidationPipe(daysQuery)) q: z.infer<typeof daysQuery>,
  ) {
    return this.mediaBuying.analyze(this.reader(t, a), q.days);
  }

  @Post('advisor')
  @HttpCode(200)
  @RequirePermission(Permission.AI_USE)
  advise(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Body(new ZodValidationPipe(advisorRequestSchema)) body: AdvisorRequest,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.advisor.advise(this.actor(t, a, meta), body);
  }

  private actor(t: TenantContext, a: AuthContext, meta: RequestMeta): OptActor {
    return { companyId: t.companyId, userId: a.userId, permissions: t.permissions, meta };
  }
  private reader(t: TenantContext, a: AuthContext) {
    return { companyId: t.companyId, userId: a.userId };
  }

  @Get('rules')
  @RequirePermission(Permission.CAMPAIGNS_READ)
  async rules(@CurrentTenant() t: TenantContext, @CurrentAuth() a: AuthContext) {
    return { data: await this.opt.rules(this.reader(t, a)) };
  }

  @Post('rules')
  @RequirePermission(Permission.OPTIMIZATION_MANAGE)
  createRule(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Body(new ZodValidationPipe(playbookRuleSchema)) body: PlaybookRuleInput,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.opt.createRule(this.actor(t, a, meta), body);
  }

  @Put('rules/:id')
  @RequirePermission(Permission.OPTIMIZATION_MANAGE)
  updateRule(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Param('id', uuidPipe) id: string,
    @Body(new ZodValidationPipe(playbookRuleUpdateSchema))
    body: { version: number; rule: PlaybookRuleInput },
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.opt.updateRule(this.actor(t, a, meta), id, body.version, body.rule);
  }

  @Delete('rules/:id')
  @HttpCode(204)
  @RequirePermission(Permission.OPTIMIZATION_MANAGE)
  async deleteRule(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Param('id', uuidPipe) id: string,
    @ReqMeta() meta: RequestMeta,
  ): Promise<void> {
    await this.opt.deleteRule(this.actor(t, a, meta), id);
  }

  @Get('rules/export')
  @RequirePermission(Permission.CAMPAIGNS_READ)
  async exportRules(@CurrentTenant() t: TenantContext, @CurrentAuth() a: AuthContext) {
    const rules = await this.opt.rules(this.reader(t, a));
    return {
      format: 'amos-playbook/1',
      rules: rules.map((r) => ({
        name: r.name,
        ...(r.objective ? { objective: r.objective } : {}),
        kpi: r.kpi,
        mode: r.mode,
        operator: r.operator,
        threshold: r.threshold,
        minSpend: r.minSpend,
        action: r.action,
        ...(r.actionPercent !== undefined ? { actionPercent: r.actionPercent } : {}),
        rationale: r.rationale,
        enabled: r.enabled,
      })),
    };
  }

  @Post('rules/import')
  @HttpCode(200)
  @RequirePermission(Permission.OPTIMIZATION_MANAGE)
  importRules(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Body(new ZodValidationPipe(playbookImportSchema)) body: { rules: PlaybookRuleInput[] },
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.opt.importRules(this.actor(t, a, meta), body.rules);
  }

  @Get('performance')
  @RequirePermission(Permission.CAMPAIGNS_READ)
  async performance(@CurrentTenant() t: TenantContext, @CurrentAuth() a: AuthContext) {
    return { data: await this.opt.performance(this.reader(t, a)) };
  }

  @Get('settings')
  @RequirePermission(Permission.CAMPAIGNS_READ)
  settings(@CurrentTenant() t: TenantContext, @CurrentAuth() a: AuthContext) {
    return this.opt.settings(this.reader(t, a));
  }

  /** Enabling automatic actions is a spend-control decision: spend:approve. */
  @Put('settings')
  @RequirePermission(Permission.SPEND_APPROVE)
  updateSettings(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Body(new ZodValidationPipe(optimizationSettingsSchema)) body: OptimizationSettingsInput,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.opt.updateSettings(this.actor(t, a, meta), body);
  }

  @Post('run')
  @HttpCode(200)
  @RequirePermission(Permission.OPTIMIZATION_MANAGE)
  run(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.opt.run(this.actor(t, a, meta));
  }

  @Get('recommendations')
  @RequirePermission(Permission.CAMPAIGNS_READ)
  async list(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Query(new ZodValidationPipe(statusQuery)) q: z.infer<typeof statusQuery>,
  ) {
    return { data: await this.opt.list(this.reader(t, a), q.status) };
  }

  @Post('recommendations/:id/accept')
  @HttpCode(200)
  @RequirePermission(Permission.OPTIMIZATION_MANAGE)
  accept(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Param('id', uuidPipe) id: string,
    @Body(new ZodValidationPipe(recommendationAcceptSchema)) body: RecommendationAccept,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.opt.accept(this.actor(t, a, meta), id, body);
  }

  @Post('recommendations/:id/dismiss')
  @HttpCode(204)
  @RequirePermission(Permission.OPTIMIZATION_MANAGE)
  async dismiss(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Param('id', uuidPipe) id: string,
    @Body(new ZodValidationPipe(recommendationDismissSchema)) body: { note?: string },
    @ReqMeta() meta: RequestMeta,
  ): Promise<void> {
    await this.opt.dismiss(this.actor(t, a, meta), id, body.note ?? '');
  }

  @Post('recommendations/:id/feedback')
  @HttpCode(204)
  @RequirePermission(Permission.OPTIMIZATION_MANAGE)
  async feedback(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Param('id', uuidPipe) id: string,
    @Body(new ZodValidationPipe(recommendationFeedbackSchema)) body: RecommendationFeedback,
    @ReqMeta() meta: RequestMeta,
  ): Promise<void> {
    await this.opt.feedback(this.actor(t, a, meta), id, body);
  }

  @Get('experiments')
  @RequirePermission(Permission.CAMPAIGNS_READ)
  async experiments(@CurrentTenant() t: TenantContext, @CurrentAuth() a: AuthContext) {
    return { data: await this.opt.experiments(this.reader(t, a)) };
  }

  @Post('experiments')
  @RequirePermission(Permission.OPTIMIZATION_MANAGE)
  createExperiment(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Body(new ZodValidationPipe(experimentCreateSchema)) body: ExperimentCreate,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.opt.createExperiment(this.actor(t, a, meta), body);
  }

  @Post('experiments/:id/decision')
  @HttpCode(200)
  @RequirePermission(Permission.OPTIMIZATION_MANAGE)
  decide(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Param('id', uuidPipe) id: string,
    @Body(new ZodValidationPipe(experimentDecisionSchema))
    body: { status: 'completed' | 'stopped'; decision: string },
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.opt.decideExperiment(this.actor(t, a, meta), id, body);
  }
}
