import { Body, Controller, Get, Param, Post } from '@nestjs/common';
import { ApiCookieAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import {
  describeObjective,
  OBJECTIVES,
  Permission,
  planGenerateSchema,
  type PlanGenerateRequest,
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
import { StrategyService } from './strategy.service.js';

@ApiTags('strategy')
@ApiCookieAuth()
@Controller({ path: 'companies/:companyId/strategy', version: '1' })
export class StrategyController {
  constructor(private readonly strategy: StrategyService) {}

  @Get('objectives')
  @RequirePermission(Permission.COMPANY_READ)
  objectives() {
    return { data: OBJECTIVES.map(describeObjective) };
  }

  @Get('objectives/:objective')
  @RequirePermission(Permission.COMPANY_READ)
  objective(
    @Param('objective', new ZodValidationPipe(z.enum(OBJECTIVES)))
    objective: (typeof OBJECTIVES)[number],
  ) {
    return describeObjective(objective);
  }

  @Post('plans/generate')
  @RequirePermission(Permission.RESEARCH_MANAGE)
  generate(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Body(new ZodValidationPipe(planGenerateSchema)) body: PlanGenerateRequest,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.strategy.generatePlan(
      { companyId: t.companyId, userId: a.userId, permissions: t.permissions, meta },
      body,
    );
  }
}
