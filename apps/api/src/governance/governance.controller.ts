import { Body, Controller, Get, HttpCode, Inject, Post, Put, Query, Res } from '@nestjs/common';
import { ApiCookieAuth, ApiTags } from '@nestjs/swagger';
import { and, desc, eq, gte, lt } from 'drizzle-orm';
import type { Response } from 'express';
import { z } from 'zod';
import {
  Permission,
  adminUnlockSchema,
  csvCell,
  retentionUpdateSchema,
  type RetentionUpdate,
} from '@amos/shared';
import { ReqMeta, type RequestMeta } from '../common/http/request-meta.js';
import { ZodValidationPipe } from '../common/validation/zod-validation.pipe.js';
import { ENV, type Env } from '../config/env.js';
import { Db } from '../database/db.service.js';
import { auditEvents } from '../database/schema/index.js';
import {
  CurrentAuth,
  CurrentTenant,
  RequirePermission,
  type AuthContext,
  type TenantContext,
} from '../auth/auth.context.js';
import { AdminService, toAuditView } from './admin.service.js';
import { RetentionService } from './retention.service.js';

const EXPORT_MAX_ROWS = 50_000;
const exportQuery = z.strictObject({
  from: z.iso.date(),
  to: z.iso.date(),
});
const platformQuery = z.strictObject({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  cursor: z.coerce.number().int().positive().optional(),
  action: z
    .string()
    .regex(/^[a-z_.]{1,64}$/)
    .optional(),
});
const alertsQuery = z.strictObject({ hours: z.coerce.number().int().min(1).max(720).default(24) });

/** Tenant governance: retention settings and audit export (PP-06, PP-07). */
@ApiTags('governance')
@ApiCookieAuth()
@Controller({ path: 'companies/:companyId', version: '1' })
export class GovernanceController {
  constructor(
    private readonly retention: RetentionService,
    private readonly db: Db,
  ) {}

  @Get('retention')
  @RequirePermission(Permission.AUDIT_READ)
  get(@CurrentTenant() t: TenantContext, @CurrentAuth() a: AuthContext) {
    return this.retention.get({ companyId: t.companyId, userId: a.userId });
  }

  @Put('retention')
  @RequirePermission(Permission.COMPANY_UPDATE)
  update(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Body(new ZodValidationPipe(retentionUpdateSchema)) body: RetentionUpdate,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.retention.update({ companyId: t.companyId, userId: a.userId, meta }, body);
  }

  /** CSV of the company's own audit trail (RLS-scoped), formula-injection safe. */
  @Get('audit-events/export.csv')
  @RequirePermission(Permission.AUDIT_READ)
  async exportAudit(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Query(new ZodValidationPipe(exportQuery)) q: z.infer<typeof exportQuery>,
    @Res() res: Response,
  ): Promise<void> {
    const to = new Date(`${q.to}T00:00:00Z`);
    to.setUTCDate(to.getUTCDate() + 1);
    const rows = await this.db.tx({ companyId: t.companyId, userId: a.userId }, (tx) =>
      tx
        .select()
        .from(auditEvents)
        .where(
          and(
            eq(auditEvents.companyId, t.companyId),
            gte(auditEvents.createdAt, new Date(`${q.from}T00:00:00Z`)),
            lt(auditEvents.createdAt, to),
          ),
        )
        .orderBy(desc(auditEvents.id))
        .limit(EXPORT_MAX_ROWS),
    );
    const header = [
      'id',
      'time',
      'action',
      'outcome',
      'actor',
      'target_type',
      'target_id',
      'ip',
      'details',
    ];
    const lines = [header.join(',')].concat(
      rows
        .map(toAuditView)
        .map((r) =>
          [
            r.id,
            r.createdAt,
            r.action,
            r.outcome,
            r.actorUserId,
            r.targetType,
            r.targetId,
            r.ipAddress,
            JSON.stringify(r.metadata),
          ]
            .map(csvCell)
            .join(','),
        ),
    );
    res
      .status(200)
      .type('text/csv; charset=utf-8')
      .setHeader('Content-Disposition', `attachment; filename="audit_${q.from}_${q.to}.csv"`)
      .setHeader('X-Content-Type-Options', 'nosniff')
      .send(`${lines.join('\r\n')}\r\n`);
  }
}

/** Platform administration (PP-06, PP-08): verified, MFA-protected platform admins only. */
@ApiTags('admin')
@ApiCookieAuth()
@Controller({ path: 'admin', version: '1' })
export class AdminController {
  constructor(
    private readonly admin: AdminService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  @Get('audit')
  audit(
    @CurrentAuth() a: AuthContext,
    @Query(new ZodValidationPipe(platformQuery)) q: z.infer<typeof platformQuery>,
  ) {
    AdminService.assertAdmin(this.env, a);
    return this.admin.platformAudit(q);
  }

  @Get('security-alerts')
  async alerts(
    @CurrentAuth() a: AuthContext,
    @Query(new ZodValidationPipe(alertsQuery)) q: z.infer<typeof alertsQuery>,
  ) {
    AdminService.assertAdmin(this.env, a);
    return { data: await this.admin.alerts(q.hours) };
  }

  @Post('users/unlock')
  @HttpCode(204)
  async unlock(
    @CurrentAuth() a: AuthContext,
    @Body(new ZodValidationPipe(adminUnlockSchema)) body: { email: string },
    @ReqMeta() meta: RequestMeta,
  ): Promise<void> {
    AdminService.assertAdmin(this.env, a);
    await this.admin.unlock(a, body.email, meta);
  }
}
