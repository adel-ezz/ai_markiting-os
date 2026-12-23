import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put } from '@nestjs/common';
import { ApiCookieAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import {
  decisionCreateSchema,
  decisionOutcomeSchema,
  expertiseImportSchema,
  expertiseInputSchema,
  expertiseUpdateSchema,
  intelRunSchema,
  knowledgeFileSchema,
  recommendationFeedbackInputSchema,
  type RecommendationFeedbackInput,
  performanceImportSchema,
  type KnowledgeFile,
  type PerformanceImport,
  intelSettingsSchema,
  Permission,
  type DecisionCreate,
  type ExpertiseInput,
  type IntelSettings,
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
import { IntelligenceService } from './intelligence.service.js';

const uuidPipe = new ZodValidationPipe(z.uuid());

/**
 * Media buying intelligence (ADR-0034). Reading needs campaigns:read; editing the expertise base,
 * settings and the decision journal needs optimization:manage. Nothing here changes an ad account.
 */
@ApiTags('intelligence')
@ApiCookieAuth()
@Controller({ path: 'companies/:companyId/intelligence', version: '1' })
export class IntelligenceController {
  constructor(private readonly svc: IntelligenceService) {}

  private actor(t: TenantContext, a: AuthContext, meta: RequestMeta) {
    return { companyId: t.companyId, userId: a.userId, meta };
  }

  @Get('expertise')
  @RequirePermission(Permission.CAMPAIGNS_READ)
  async expertise(@CurrentTenant() t: TenantContext, @CurrentAuth() a: AuthContext) {
    return { data: await this.svc.expertise({ companyId: t.companyId, userId: a.userId }) };
  }

  @Post('expertise')
  @RequirePermission(Permission.OPTIMIZATION_MANAGE)
  async createExpertise(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Body(new ZodValidationPipe(expertiseInputSchema)) body: ExpertiseInput,
    @ReqMeta() meta: RequestMeta,
  ) {
    return { data: await this.svc.createExpertise(this.actor(t, a, meta), body) };
  }

  @Post('expertise/import')
  @HttpCode(200)
  @RequirePermission(Permission.OPTIMIZATION_MANAGE)
  async importExpertise(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Body(new ZodValidationPipe(expertiseImportSchema)) body: { entries: ExpertiseInput[] },
    @ReqMeta() meta: RequestMeta,
  ) {
    return { data: await this.svc.importExpertise(this.actor(t, a, meta), body.entries) };
  }

  /** CSV / Excel entries or PDF text, imported as disabled drafts for review. */
  @Post('expertise/import-file')
  @HttpCode(200)
  @RequirePermission(Permission.OPTIMIZATION_MANAGE)
  async importFile(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Body(new ZodValidationPipe(knowledgeFileSchema)) body: KnowledgeFile,
    @ReqMeta() meta: RequestMeta,
  ) {
    return { data: await this.svc.importExpertiseFile(this.actor(t, a, meta), body) };
  }

  @Post('expertise/import-notes')
  @HttpCode(200)
  @RequirePermission(Permission.OPTIMIZATION_MANAGE)
  async importNotes(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @ReqMeta() meta: RequestMeta,
  ) {
    return { data: await this.svc.importNotes(this.actor(t, a, meta)) };
  }

  @Put('expertise/:id')
  @RequirePermission(Permission.OPTIMIZATION_MANAGE)
  async updateExpertise(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Param('id', uuidPipe) id: string,
    @Body(new ZodValidationPipe(expertiseUpdateSchema))
    body: { version: number; entry: ExpertiseInput },
    @ReqMeta() meta: RequestMeta,
  ) {
    return {
      data: await this.svc.updateExpertise(this.actor(t, a, meta), id, body.version, body.entry),
    };
  }

  @Delete('expertise/:id')
  @HttpCode(204)
  @RequirePermission(Permission.OPTIMIZATION_MANAGE)
  async deleteExpertise(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Param('id', uuidPipe) id: string,
    @ReqMeta() meta: RequestMeta,
  ): Promise<void> {
    await this.svc.deleteExpertise(this.actor(t, a, meta), id);
  }

  @Get('expertise/:id/revisions')
  @RequirePermission(Permission.CAMPAIGNS_READ)
  async revisions(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Param('id', uuidPipe) id: string,
  ) {
    return { data: await this.svc.revisions({ companyId: t.companyId, userId: a.userId }, id) };
  }

  @Get('settings')
  @RequirePermission(Permission.CAMPAIGNS_READ)
  async settings(@CurrentTenant() t: TenantContext, @CurrentAuth() a: AuthContext) {
    return { data: await this.svc.settings({ companyId: t.companyId, userId: a.userId }) };
  }

  @Put('settings')
  @RequirePermission(Permission.OPTIMIZATION_MANAGE)
  async updateSettings(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Body(new ZodValidationPipe(intelSettingsSchema)) body: IntelSettings,
    @ReqMeta() meta: RequestMeta,
  ) {
    return { data: await this.svc.updateSettings(this.actor(t, a, meta), body) };
  }

  /** Runs the analysis and stores the report; read-only towards ad platforms. */
  @Post('reports')
  @RequirePermission(Permission.CAMPAIGNS_READ)
  async run(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Body(new ZodValidationPipe(intelRunSchema)) body: { days: number },
    @ReqMeta() meta: RequestMeta,
  ) {
    return { data: await this.svc.run(this.actor(t, a, meta), body.days) };
  }

  /** Historical replay of an uploaded past-performance file (CSV / Excel). */
  @Post('reports/import-history')
  @RequirePermission(Permission.OPTIMIZATION_MANAGE)
  async importHistory(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Body(new ZodValidationPipe(performanceImportSchema)) body: PerformanceImport,
    @ReqMeta() meta: RequestMeta,
  ) {
    return { data: await this.svc.replayHistory(this.actor(t, a, meta), body) };
  }

  @Get('reports')
  @RequirePermission(Permission.CAMPAIGNS_READ)
  async reports(@CurrentTenant() t: TenantContext, @CurrentAuth() a: AuthContext) {
    return { data: await this.svc.reports({ companyId: t.companyId, userId: a.userId }) };
  }

  @Get('reports/:id')
  @RequirePermission(Permission.CAMPAIGNS_READ)
  async report(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Param('id', uuidPipe) id: string,
  ) {
    return { data: await this.svc.report({ companyId: t.companyId, userId: a.userId }, id) };
  }

  /** The founder's verdict on one recommendation; each call adds a new version. */
  @Post('reports/:id/feedback')
  @RequirePermission(Permission.OPTIMIZATION_MANAGE)
  async feedback(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Param('id', uuidPipe) id: string,
    @Body(new ZodValidationPipe(recommendationFeedbackInputSchema))
    body: RecommendationFeedbackInput,
    @ReqMeta() meta: RequestMeta,
  ) {
    return { data: await this.svc.addFeedback(this.actor(t, a, meta), id, body) };
  }

  @Get('reports/:id/feedback')
  @RequirePermission(Permission.CAMPAIGNS_READ)
  async feedbackHistory(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Param('id', uuidPipe) id: string,
  ) {
    return {
      data: await this.svc.feedbackHistory({ companyId: t.companyId, userId: a.userId }, id),
    };
  }

  @Get('accuracy')
  @RequirePermission(Permission.CAMPAIGNS_READ)
  async accuracy(@CurrentTenant() t: TenantContext, @CurrentAuth() a: AuthContext) {
    return { data: await this.svc.accuracy({ companyId: t.companyId, userId: a.userId }) };
  }

  @Get('decisions')
  @RequirePermission(Permission.CAMPAIGNS_READ)
  async decisions(@CurrentTenant() t: TenantContext, @CurrentAuth() a: AuthContext) {
    return { data: await this.svc.decisionsList({ companyId: t.companyId, userId: a.userId }) };
  }

  @Post('decisions')
  @RequirePermission(Permission.OPTIMIZATION_MANAGE)
  async decide(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Body(new ZodValidationPipe(decisionCreateSchema)) body: DecisionCreate,
    @ReqMeta() meta: RequestMeta,
  ) {
    return { data: await this.svc.decide(this.actor(t, a, meta), body) };
  }

  @Put('decisions/:id/outcome')
  @RequirePermission(Permission.OPTIMIZATION_MANAGE)
  async outcome(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Param('id', uuidPipe) id: string,
    @Body(new ZodValidationPipe(decisionOutcomeSchema))
    body: { outcome: 'success' | 'failure' | 'inconclusive'; note: string },
    @ReqMeta() meta: RequestMeta,
  ) {
    return { data: await this.svc.setOutcome(this.actor(t, a, meta), id, body) };
  }

  @Post('decisions/review')
  @HttpCode(200)
  @RequirePermission(Permission.OPTIMIZATION_MANAGE)
  async review(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @ReqMeta() meta: RequestMeta,
  ) {
    return { data: await this.svc.reviewDue(this.actor(t, a, meta)) };
  }
}
