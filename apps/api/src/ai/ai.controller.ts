import { Body, Controller, Get, Param, Post, Put, Query } from '@nestjs/common';
import { ApiCookieAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import {
  aiRunRequestSchema,
  approvalDecisionSchema,
  Permission,
  updateAiSettingsSchema,
  uuidParam,
  type AiProviderInfo,
  type AiRunRequest,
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
import { ApprovalsService } from '../approvals/approvals.service.js';
import { ProviderRegistry } from './providers/provider-registry.js';
import { AiService } from './ai.service.js';
import { BudgetService } from './budget.service.js';

const statusQuery = z.object({
  status: z.enum(['pending', 'approved', 'rejected', 'expired', 'executed', 'failed']).optional(),
});

@ApiTags('ai')
@ApiCookieAuth()
@Controller({ path: 'companies/:companyId', version: '1' })
export class AiController {
  constructor(
    private readonly ai: AiService,
    private readonly budget: BudgetService,
    private readonly approvals: ApprovalsService,
    private readonly providers: ProviderRegistry,
  ) {}

  @Post('ai/run')
  @RequirePermission(Permission.AI_USE)
  run(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Body(new ZodValidationPipe(aiRunRequestSchema)) body: AiRunRequest,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.ai.run(
      { companyId: t.companyId, userId: a.userId, permissions: t.permissions, meta },
      body,
    );
  }

  @Get('ai/conversations')
  @RequirePermission(Permission.AI_USE)
  async conversations(@CurrentTenant() t: TenantContext, @CurrentAuth() a: AuthContext) {
    return { data: await this.ai.listConversations({ companyId: t.companyId, userId: a.userId }) };
  }

  @Get('ai/conversations/:conversationId/messages')
  @RequirePermission(Permission.AI_USE)
  async messages(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Param('conversationId', new ZodValidationPipe(uuidParam)) id: string,
  ) {
    return { data: await this.ai.messages({ companyId: t.companyId, userId: a.userId }, id) };
  }

  @Get('ai/settings')
  @RequirePermission(Permission.AI_SETTINGS)
  settings(@CurrentTenant() t: TenantContext, @CurrentAuth() a: AuthContext) {
    return this.budget.getSettings({ companyId: t.companyId, userId: a.userId });
  }

  @Put('ai/settings')
  @RequirePermission(Permission.AI_SETTINGS)
  updateSettings(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Body(new ZodValidationPipe(updateAiSettingsSchema))
    body: z.infer<typeof updateAiSettingsSchema>,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.budget.updateSettings({ companyId: t.companyId, userId: a.userId }, body, meta);
  }

  @Get('ai/providers')
  @RequirePermission(Permission.AI_SETTINGS)
  aiProviders(): { data: AiProviderInfo[] } {
    return {
      data: this.providers.list().map((p) => ({
        id: p.id,
        mock: p.mock,
        requiresCredential: p.requiresCredential,
        models: p.models().map((m) => ({ ...m })),
      })),
    };
  }

  @Get('ai/usage')
  @RequirePermission(Permission.AI_SETTINGS)
  async usage(@CurrentTenant() t: TenantContext, @CurrentAuth() a: AuthContext) {
    const actor = { companyId: t.companyId, userId: a.userId };
    const [used, settings] = await Promise.all([
      this.budget.monthUsage(actor),
      this.budget.getSettings(actor),
    ]);
    return {
      month: used,
      limits: { tokens: settings.monthlyTokenLimit, costMicros: settings.monthlyCostLimitMicros },
    };
  }

  @Get('approvals')
  @RequirePermission(Permission.APPROVALS_READ)
  async listApprovals(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Query(new ZodValidationPipe(statusQuery)) q: z.infer<typeof statusQuery>,
  ) {
    return {
      data: await this.approvals.list({ companyId: t.companyId, userId: a.userId }, q.status),
    };
  }

  /** Human decision. On approval the action runs with the APPROVER's permissions, re-validated. */
  @Post('approvals/:approvalId/decision')
  @RequirePermission(Permission.APPROVALS_DECIDE)
  async decide(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Param('approvalId', new ZodValidationPipe(uuidParam)) id: string,
    @Body(new ZodValidationPipe(approvalDecisionSchema))
    body: z.infer<typeof approvalDecisionSchema>,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.ai.decideApproval(
      { companyId: t.companyId, userId: a.userId, meta, permissions: t.permissions },
      id,
      body.decision,
      body.note,
    );
  }
}
