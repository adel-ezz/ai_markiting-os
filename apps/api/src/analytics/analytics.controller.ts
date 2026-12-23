import { Body, Controller, Delete, Get, HttpCode, Param, Post, Query, Res } from '@nestjs/common';
import { ApiCookieAuth, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { z } from 'zod';
import {
  analyticsQuerySchema,
  Permission,
  reportGenerateSchema,
  reportScheduleSchema,
  type AnalyticsQuery,
  type ReportGenerate,
  type ReportScheduleInput,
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
import { AnalyticsService } from './analytics.service.js';
import { ReportsService } from './reports.service.js';

const uuidPipe = new ZodValidationPipe(z.uuid());

@ApiTags('analytics')
@ApiCookieAuth()
@Controller({ path: 'companies/:companyId', version: '1' })
export class AnalyticsController {
  constructor(
    private readonly analytics: AnalyticsService,
    private readonly reports: ReportsService,
  ) {}

  private actor(t: TenantContext, a: AuthContext, meta: RequestMeta) {
    return { companyId: t.companyId, userId: a.userId, permissions: t.permissions, meta };
  }

  @Get('analytics/overview')
  @RequirePermission(Permission.ANALYTICS_READ)
  overview(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Query(new ZodValidationPipe(analyticsQuerySchema)) q: AnalyticsQuery,
  ) {
    return this.analytics.overview({ companyId: t.companyId, userId: a.userId }, q);
  }

  @Get('analytics/export.csv')
  @RequirePermission(Permission.ANALYTICS_READ)
  async exportCsv(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Query(new ZodValidationPipe(analyticsQuerySchema)) q: AnalyticsQuery,
    @Res() res: Response,
  ): Promise<void> {
    const csv = await this.analytics.exportCsv({ companyId: t.companyId, userId: a.userId }, q);
    res
      .status(200)
      .type('text/csv; charset=utf-8')
      .setHeader('Content-Disposition', `attachment; filename="campaigns_${q.from}_${q.to}.csv"`)
      .setHeader('X-Content-Type-Options', 'nosniff')
      .send(csv);
  }

  @Get('reports')
  @RequirePermission(Permission.ANALYTICS_READ)
  async list(@CurrentTenant() t: TenantContext, @CurrentAuth() a: AuthContext) {
    return { data: await this.reports.list({ companyId: t.companyId, userId: a.userId }) };
  }

  @Post('reports')
  @RequirePermission(Permission.REPORTS_MANAGE)
  generate(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Body(new ZodValidationPipe(reportGenerateSchema)) body: ReportGenerate,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.reports.generate(this.actor(t, a, meta), body);
  }

  @Get('reports/:id')
  @RequirePermission(Permission.ANALYTICS_READ)
  get(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Param('id', uuidPipe) id: string,
  ) {
    return this.reports.get({ companyId: t.companyId, userId: a.userId }, id);
  }

  @Delete('reports/:id')
  @HttpCode(204)
  @RequirePermission(Permission.REPORTS_MANAGE)
  async remove(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Param('id', uuidPipe) id: string,
    @ReqMeta() meta: RequestMeta,
  ): Promise<void> {
    await this.reports.remove(this.actor(t, a, meta), id);
  }

  @Get('report-schedules')
  @RequirePermission(Permission.ANALYTICS_READ)
  async schedules(@CurrentTenant() t: TenantContext, @CurrentAuth() a: AuthContext) {
    return { data: await this.reports.schedules({ companyId: t.companyId, userId: a.userId }) };
  }

  @Post('report-schedules')
  @RequirePermission(Permission.REPORTS_MANAGE)
  createSchedule(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Body(new ZodValidationPipe(reportScheduleSchema)) body: ReportScheduleInput,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.reports.createSchedule(this.actor(t, a, meta), body);
  }

  @Delete('report-schedules/:id')
  @HttpCode(204)
  @RequirePermission(Permission.REPORTS_MANAGE)
  async deleteSchedule(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Param('id', uuidPipe) id: string,
    @ReqMeta() meta: RequestMeta,
  ): Promise<void> {
    await this.reports.deleteSchedule(this.actor(t, a, meta), id);
  }
}
