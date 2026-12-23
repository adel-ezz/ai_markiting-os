import { NotificationsService } from '../notifications/notifications.service.js';
import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { and, desc, eq } from 'drizzle-orm';
import {
  ErrorCode,
  lastCompletePeriod,
  nextRunAt,
  Permission,
  type AnalyticsOverview,
  type ReportGenerate,
  type ReportScheduleInput,
  type ReportScheduleView,
  type ReportSummaryView,
  type ReportView,
} from '@amos/shared';
import { AppException } from '../common/errors/app.exception.js';
import type { RequestMeta } from '../common/http/request-meta.js';
import { AuditService } from '../audit/audit.service.js';
import { AiService } from '../ai/ai.service.js';
import { CompaniesService } from '../companies/companies.service.js';
import { Db } from '../database/db.service.js';
import { reports, reportSchedules } from '../database/schema/index.js';
import { JobsService, type Job } from '../jobs/jobs.service.js';
import { AnalyticsService } from './analytics.service.js';

export interface ReportActor {
  companyId: string;
  userId: string;
  permissions: readonly Permission[];
  meta: RequestMeta;
}

type ReportRow = typeof reports.$inferSelect;
type ScheduleRow = typeof reportSchedules.$inferSelect;
const SYSTEM_META: RequestMeta = { ip: null, userAgent: 'amos-scheduler', requestId: 'scheduler' };

const summaryView = (r: ReportRow): ReportSummaryView => ({
  id: r.id,
  title: r.title,
  periodFrom: r.periodFrom,
  periodTo: r.periodTo,
  filters: r.filters,
  mock: r.mock,
  summaryMock: r.summaryMock,
  scheduled: r.scheduleId !== null,
  createdAt: r.createdAt.toISOString(),
});
const scheduleView = (r: ScheduleRow): ReportScheduleView => ({
  id: r.id,
  title: r.title,
  frequency: r.frequency,
  filters: r.filters,
  aiSummary: r.aiSummary,
  active: r.active,
  nextRunAt: r.nextRunAt.toISOString(),
  lastRunAt: r.lastRunAt?.toISOString() ?? null,
  lastError: r.lastError,
});

/** Compact, numbers-only material for the AI narrative (no raw rows, no PII). */
export function metricsBrief(o: AnalyticsOverview): string {
  const fmt = (v: number | null) => (v === null ? 'n/a' : String(Math.round(v * 100) / 100));
  const lines = [
    `Period ${o.range.from}..${o.range.to}; currencies ${o.currencies.join(', ') || 'none'}.`,
  ];
  for (const s of o.byObjective) {
    const part = (items: typeof s.primary) =>
      items
        .map(
          (i) =>
            `${i.id}=${fmt(i.value)}${i.change === null ? '' : ` (${i.change >= 0 ? '+' : ''}${Math.round(i.change * 100)}%)`}`,
        )
        .join(', ');
    lines.push(
      `Objective ${s.objective ?? 'other'}: primary ${part(s.primary)}; secondary ${part(s.secondary)}; do not judge by ${s.notUsed.join(', ') || '-'}.`,
    );
  }
  return lines.join('\n');
}

@Injectable()
export class ReportsService implements OnModuleInit {
  private readonly log = new Logger('Reports');

  constructor(
    private readonly db: Db,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
    private readonly analytics: AnalyticsService,
    private readonly ai: AiService,
    private readonly companies: CompaniesService,
    private readonly jobs: JobsService,
  ) {}

  onModuleInit(): void {
    this.jobs.register('report_run', (job) => this.runSchedule(job));
  }

  async generate(
    actor: ReportActor,
    input: ReportGenerate,
    scheduleId: string | null = null,
  ): Promise<ReportView> {
    if (input.to < input.from)
      throw new AppException(ErrorCode.VALIDATION_FAILED, 'The period end is before its start.');
    if (input.aiSummary && !actor.permissions.includes(Permission.AI_USE))
      throw new AppException(ErrorCode.FORBIDDEN, 'AI summaries need the ai:use permission.');
    const filters = {
      ...(input.platform ? { platform: input.platform } : {}),
      ...(input.objective ? { objective: input.objective } : {}),
    };
    const snapshot = await this.analytics.overview(actor, {
      from: input.from,
      to: input.to,
      ...filters,
      compare: true,
    });
    let summary = '';
    let summaryProvider: string | null = null;
    let summaryMock = false;
    if (input.aiSummary && snapshot.campaigns.length > 0) {
      const out = await this.ai.generate(actor, {
        feature: 'report_summary',
        instruction:
          'Write a short executive summary (max 6 bullet points) of this advertising performance. ' +
          'Judge each objective only by its primary KPIs; never judge an objective by the KPIs listed as "do not judge by". ' +
          'Mention notable changes versus the previous period. If data is synthetic, say so.',
        sources: [{ label: 'metrics', content: metricsBrief(snapshot) }],
        maxOutputTokens: 600,
      });
      summary = out.text;
      summaryProvider = out.provider;
      summaryMock = out.mock;
    }
    const row = await this.db.tx(actor, async (tx) => {
      const [r] = await tx
        .insert(reports)
        .values({
          companyId: actor.companyId,
          title: input.title,
          periodFrom: input.from,
          periodTo: input.to,
          filters,
          snapshot: snapshot as unknown as Record<string, unknown>,
          summary,
          summaryProvider,
          summaryMock,
          mock: snapshot.mock,
          scheduleId,
          createdBy: actor.userId || null,
        })
        .returning();
      if (!r) throw new Error('insert returned no row');
      await this.audit.record(
        tx,
        {
          action: 'report.generate',
          companyId: actor.companyId,
          actorUserId: actor.userId || null,
          targetType: 'report',
          targetId: r.id,
          metadata: { from: input.from, to: input.to, aiSummary: input.aiSummary, scheduleId },
        },
        actor.meta,
      );
      return r;
    });
    return { ...summaryView(row), summary, snapshot };
  }

  async list(actor: { companyId: string; userId: string }): Promise<ReportSummaryView[]> {
    const rows = await this.db.tx(actor, (tx) =>
      tx
        .select()
        .from(reports)
        .where(eq(reports.companyId, actor.companyId))
        .orderBy(desc(reports.createdAt))
        .limit(200),
    );
    return rows.map(summaryView);
  }

  async get(actor: { companyId: string; userId: string }, id: string): Promise<ReportView> {
    const [r] = await this.db.tx(actor, (tx) =>
      tx
        .select()
        .from(reports)
        .where(and(eq(reports.id, id), eq(reports.companyId, actor.companyId)))
        .limit(1),
    );
    if (!r) throw new AppException(ErrorCode.NOT_FOUND, 'Report not found.');
    return {
      ...summaryView(r),
      summary: r.summary,
      snapshot: r.snapshot as unknown as AnalyticsOverview,
    };
  }

  async remove(actor: ReportActor, id: string): Promise<void> {
    await this.db.tx(actor, async (tx) => {
      const gone = await tx
        .delete(reports)
        .where(and(eq(reports.id, id), eq(reports.companyId, actor.companyId)))
        .returning({ id: reports.id });
      if (gone.length === 0) throw new AppException(ErrorCode.NOT_FOUND, 'Report not found.');
      await this.audit.record(
        tx,
        {
          action: 'report.delete',
          companyId: actor.companyId,
          actorUserId: actor.userId,
          targetType: 'report',
          targetId: id,
        },
        actor.meta,
      );
    });
  }

  async schedules(actor: { companyId: string; userId: string }): Promise<ReportScheduleView[]> {
    const rows = await this.db.tx(actor, (tx) =>
      tx
        .select()
        .from(reportSchedules)
        .where(eq(reportSchedules.companyId, actor.companyId))
        .orderBy(desc(reportSchedules.createdAt)),
    );
    return rows.map(scheduleView);
  }

  async createSchedule(
    actor: ReportActor,
    input: ReportScheduleInput,
  ): Promise<ReportScheduleView> {
    if (input.aiSummary && !actor.permissions.includes(Permission.AI_USE))
      throw new AppException(ErrorCode.FORBIDDEN, 'AI summaries need the ai:use permission.');
    const runAt = nextRunAt(input.frequency, new Date());
    const row = await this.db.tx(actor, async (tx) => {
      const [r] = await tx
        .insert(reportSchedules)
        .values({
          companyId: actor.companyId,
          title: input.title,
          frequency: input.frequency,
          filters: {
            ...(input.platform ? { platform: input.platform } : {}),
            ...(input.objective ? { objective: input.objective } : {}),
          },
          aiSummary: input.aiSummary,
          nextRunAt: runAt,
          createdBy: actor.userId,
        })
        .returning();
      if (!r) throw new Error('insert returned no row');
      await this.jobs.enqueue(tx, {
        companyId: actor.companyId,
        kind: 'report_run',
        targetId: r.id,
        runAt,
      });
      await this.audit.record(
        tx,
        {
          action: 'report_schedule.create',
          companyId: actor.companyId,
          actorUserId: actor.userId,
          targetType: 'report_schedule',
          targetId: r.id,
          metadata: { frequency: input.frequency },
        },
        actor.meta,
      );
      return r;
    });
    return scheduleView(row);
  }

  async deleteSchedule(actor: ReportActor, id: string): Promise<void> {
    await this.db.tx(actor, async (tx) => {
      const gone = await tx
        .delete(reportSchedules)
        .where(and(eq(reportSchedules.id, id), eq(reportSchedules.companyId, actor.companyId)))
        .returning({ id: reportSchedules.id });
      if (gone.length === 0) throw new AppException(ErrorCode.NOT_FOUND, 'Schedule not found.');
      await this.jobs.cancel(tx, id, ['report_run']);
      await this.audit.record(
        tx,
        {
          action: 'report_schedule.delete',
          companyId: actor.companyId,
          actorUserId: actor.userId,
          targetType: 'report_schedule',
          targetId: id,
        },
        actor.meta,
      );
    });
  }

  /**
   * Job handler. Runs with the schedule creator's CURRENT permissions (re-read now): if they lost
   * reports:manage the schedule is deactivated; if they lost ai:use the narrative is skipped.
   */
  private async runSchedule(job: Job): Promise<void> {
    const ctx = { companyId: job.companyId, userId: '' };
    const [s] = await this.db.tx(ctx, (tx) =>
      tx
        .select()
        .from(reportSchedules)
        .where(
          and(eq(reportSchedules.id, job.targetId), eq(reportSchedules.companyId, job.companyId)),
        ),
    );
    if (!s || !s.active) return;
    const permissions = await this.companies.currentPermissions(job.companyId, s.createdBy);
    const now = new Date();
    const finish = (patch: Partial<ScheduleRow>, reschedule: boolean) =>
      this.db.tx({ companyId: job.companyId, userId: s.createdBy }, async (tx) => {
        const next = nextRunAt(s.frequency, now);
        await tx
          .update(reportSchedules)
          .set({ ...patch, ...(reschedule ? { nextRunAt: next } : {}) })
          .where(eq(reportSchedules.id, s.id));
        if (reschedule)
          await this.jobs.enqueue(tx, {
            companyId: job.companyId,
            kind: 'report_run',
            targetId: s.id,
            runAt: next,
          });
      });
    if (!permissions.includes(Permission.REPORTS_MANAGE)) {
      await finish(
        { active: false, lastError: 'The schedule owner no longer has reports:manage.' },
        false,
      );
      return;
    }
    const period = lastCompletePeriod(s.frequency, now);
    const filters = s.filters as {
      platform?: ReportGenerate['platform'];
      objective?: ReportGenerate['objective'];
    };
    try {
      await this.generate(
        { companyId: job.companyId, userId: s.createdBy, permissions, meta: SYSTEM_META },
        {
          title: `${s.title} (${period.from} – ${period.to})`,
          ...period,
          ...filters,
          aiSummary: s.aiSummary && permissions.includes(Permission.AI_USE),
        },
        s.id,
      );
      await finish({ lastRunAt: now, lastError: '' }, true);
      await this.db.tx({ companyId: job.companyId, userId: s.createdBy }, (tx) =>
        this.notifications.toUsers(tx, job.companyId, [s.createdBy], {
          kind: 'report_ready',
          params: { title: s.title },
          link: 'reports',
        }),
      );
    } catch (err) {
      this.log.warn(`Scheduled report ${s.id} failed: ${String(err)}`);
      await finish(
        {
          lastRunAt: now,
          lastError: err instanceof AppException ? err.message : 'Report generation failed.',
        },
        true,
      );
    }
  }
}
