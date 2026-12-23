import { extractPdfText, PdfError } from '../common/files/pdf-text.js';
import { readXlsx, XlsxError } from '../common/files/xlsx.js';
import { Injectable, type OnModuleInit } from '@nestjs/common';
import { and, desc, eq, lte, sql } from 'drizzle-orm';
import {
  addTotals,
  buildRecommendations,
  withIntelExplanation,
  computeKpis,
  economics,
  emptyTotals,
  ErrorCode,
  expertiseFromNote,
  expertiseInputSchema,
  judgeOutcome,
  OBJECTIVES,
  Permission,
  reliabilityOf,
  STARTER_EXPERTISE,
  type DecisionCreate,
  type DecisionOutcome,
  type DecisionView,
  type ExpertiseInput,
  type ExpertiseRevisionView,
  type ExpertiseView,
  type FunnelCounts,
  type IntelCampaign,
  type IntelInput,
  type AccuracyMonth,
  type RecommendationFeedbackInput,
  type RecommendationFeedbackView,
  accuracyRates,
  feedbackAsOutcomes,
  type ImportRowError,
  type KnowledgeFile,
  type KnowledgeImportResult,
  type PerformanceImport,
  campaignsFromPerformanceTable,
  expertiseFromTable,
  expertiseFromText,
  parseCsv,
  type IntelReportSummary,
  type IntelReportView,
  type IntelSettings,
  type KpiId,
  type MetricTotals,
  type Objective,
} from '@amos/shared';
import { AppException } from '../common/errors/app.exception.js';
import type { RequestMeta } from '../common/http/request-meta.js';
import { AuditService } from '../audit/audit.service.js';
import { CrmService } from '../crm/crm.service.js';
import { Db, type Tx } from '../database/db.service.js';
import {
  decisions,
  expertiseEntries,
  expertiseRevisions,
  intelligenceReports,
  intelligenceSettings,
  recommendationFeedback,
} from '../database/schema/index.js';
import { IntegrationsService } from '../integrations/integrations.service.js';
import { JobsService, type Job } from '../jobs/jobs.service.js';
import { ResourcesService } from '../resources/resources.service.js';
import { MediaBuyingService } from './media-buying.service.js';

export const DECISION_REVIEW_JOB = 'decision_review';
const DAY_MS = 86_400_000;
const iso = (d: Date) => d.toISOString().slice(0, 10);

type EntryRow = typeof expertiseEntries.$inferSelect;
type DecisionRow = typeof decisions.$inferSelect;
interface Actor {
  companyId: string;
  userId: string;
  meta: RequestMeta;
}

const SYSTEM_META: RequestMeta = {
  ip: null,
  userAgent: 'amos-scheduler',
  requestId: 'decision-review',
};

function entryInput(r: EntryRow): ExpertiseInput {
  return expertiseInputSchema.parse({
    kind: r.kind,
    title: r.title,
    body: r.body,
    tags: r.tags,
    ...(r.benchmark ? { benchmark: r.benchmark } : {}),
    enabled: r.enabled,
  });
}

function decisionView(r: DecisionRow): DecisionView {
  return {
    id: r.id,
    category: r.category as DecisionView['category'],
    action: r.action,
    title: r.title,
    rationale: r.rationale,
    ...(r.platform ? { platform: r.platform as NonNullable<DecisionView['platform']> } : {}),
    ...(r.campaignId ? { campaignId: r.campaignId } : {}),
    ...(r.campaignName ? { campaignName: r.campaignName } : {}),
    kpi: r.kpi as KpiId,
    expected: r.expected,
    reviewAfterDays: r.reviewAfterDays,
    ...(r.reportId ? { reportId: r.reportId } : {}),
    ...(r.recommendationKey ? { recommendationKey: r.recommendationKey } : {}),
    expertiseIds: r.expertiseIds,
    decidedBy: r.decidedBy,
    decidedAt: r.decidedAt.toISOString(),
    reviewAt: r.reviewAt.toISOString(),
    baseline: r.baseline,
    after: r.after,
    changePct: r.changePct,
    outcome: r.outcome,
    judgedBy: r.judgedBy,
    outcomeNote: r.outcomeNote,
    mock: r.mock,
  };
}

/**
 * Media buying intelligence (ADR-0034): the editable expertise base, the decision journal with
 * automatically judged outcomes, and explainable recommendation reports. Read-only towards ad
 * platforms: recommendations change nothing; acting on one goes through the existing approval
 * paths, and recording a decision only writes to this company's journal.
 */
@Injectable()
export class IntelligenceService implements OnModuleInit {
  constructor(
    private readonly db: Db,
    private readonly audit: AuditService,
    private readonly mediaBuying: MediaBuyingService,
    private readonly crm: CrmService,
    private readonly integrations: IntegrationsService,
    private readonly resources: ResourcesService,
    private readonly jobs: JobsService,
  ) {}

  onModuleInit(): void {
    this.jobs.register(DECISION_REVIEW_JOB, (job) => this.reviewJob(job));
  }

  // ---- expertise -----------------------------------------------------------------------------
  async expertise(actor: { companyId: string; userId: string }): Promise<ExpertiseView[]> {
    return this.db.tx(actor, async (tx) => {
      let rows = await tx
        .select()
        .from(expertiseEntries)
        .where(eq(expertiseEntries.companyId, actor.companyId))
        .orderBy(expertiseEntries.createdAt, expertiseEntries.id);
      if (rows.length === 0) rows = await this.seed(tx, actor);
      const judged = await tx
        .select({ ids: decisions.expertiseIds, outcome: decisions.outcome })
        .from(decisions)
        .where(eq(decisions.companyId, actor.companyId));
      return rows.map((r) => {
        const track = { success: 0, failure: 0, inconclusive: 0 };
        for (const d of judged)
          if (d.outcome !== 'pending' && d.ids.includes(r.id)) track[d.outcome]++;
        return {
          ...entryInput(r),
          id: r.id,
          version: r.version,
          source: r.source,
          track,
          createdAt: r.createdAt.toISOString(),
          updatedAt: r.updatedAt.toISOString(),
        };
      });
    });
  }

  /** First read seeds the starter entries (once): a starting point the founder edits or deletes. */
  private async seed(tx: Tx, actor: { companyId: string; userId: string }) {
    const rows = await tx
      .insert(expertiseEntries)
      .values(
        STARTER_EXPERTISE.map((e) => ({
          companyId: actor.companyId,
          ...this.columns(e),
          source: 'starter' as const,
          createdBy: null,
        })),
      )
      .returning();
    await tx.insert(expertiseRevisions).values(
      rows.map((r) => ({
        companyId: actor.companyId,
        entryId: r.id,
        version: 1,
        snapshot: entryInput(r),
        changedBy: null,
      })),
    );
    return rows;
  }

  private columns(e: ExpertiseInput) {
    return {
      kind: e.kind,
      title: e.title,
      body: e.body,
      tags: e.tags as unknown as Record<string, string[]>,
      benchmark: e.benchmark ?? null,
      enabled: e.enabled,
    };
  }

  async createExpertise(
    actor: Actor,
    input: ExpertiseInput,
    source: 'manual' | 'import' = 'manual',
  ): Promise<ExpertiseView> {
    const [created] = await this.createMany(actor, [input], source);
    if (!created) throw new Error('insert failed');
    return created;
  }

  async importExpertise(actor: Actor, entries: ExpertiseInput[]): Promise<{ imported: number }> {
    return { imported: (await this.createMany(actor, entries, 'import')).length };
  }

  /**
   * Copies active Phase 16 expertise notes (ADR-0029) into the base, skipping titles already
   * present, so the advisor's notes also inform recommendations. Safe to repeat.
   */
  async importNotes(actor: Actor): Promise<{ imported: number; skipped: number }> {
    const notes = await this.resources.list(
      { ...actor, permissions: [Permission.ANALYTICS_READ] },
      'expertise_note',
      { status: 'active', limit: 200 },
    );
    const titles = new Set((await this.expertise(actor)).map((e) => e.title.toLowerCase()));
    const entries: ExpertiseInput[] = [];
    for (const n of notes) {
      const e = expertiseFromNote(n.name, n.data);
      if (e && !titles.has(e.title.toLowerCase())) {
        titles.add(e.title.toLowerCase());
        entries.push(e);
      }
    }
    const imported = entries.length ? (await this.createMany(actor, entries, 'import')).length : 0;
    return { imported, skipped: notes.length - imported };
  }

  /**
   * Founder documents (CSV / Excel table of entries, or PDF text) become disabled drafts: nothing
   * imported shapes a recommendation until it is reviewed, scoped and enabled.
   */
  async importExpertiseFile(actor: Actor, file: KnowledgeFile): Promise<KnowledgeImportResult> {
    let entries: ExpertiseInput[];
    let errors: ImportRowError[] = [];
    try {
      if (file.format === 'pdf')
        entries = expertiseFromText(file.fileName, extractPdfText(decodeBase64(file.content)));
      else
        ({ entries, errors } = expertiseFromTable(
          file.format === 'csv' ? parseCsv(file.content) : readXlsx(decodeBase64(file.content)),
        ));
    } catch (err) {
      if (err instanceof PdfError || err instanceof XlsxError)
        throw new AppException(ErrorCode.VALIDATION_FAILED, err.message);
      throw err;
    }
    if (!entries.length)
      throw new AppException(
        ErrorCode.VALIDATION_FAILED,
        errors[0]?.message ?? 'The file contains no usable entries.',
      );
    const created = await this.createMany(actor, entries.slice(0, 200), 'import');
    await this.db.tx(actor, (tx) =>
      this.audit.record(
        tx,
        {
          action: 'intel.expertise_file_import',
          companyId: actor.companyId,
          actorUserId: actor.userId,
          targetType: 'company',
          targetId: actor.companyId,
          metadata: {
            format: file.format,
            fileName: file.fileName.slice(0, 160),
            drafts: created.length,
            errors: errors.length,
          },
        },
        actor.meta,
      ),
    );
    return { drafts: created.length, errors: errors.slice(0, 100) };
  }

  /**
   * Historical replay: past campaign results from a CSV / Excel file go through the same engine,
   * targets, expertise and track record as live data. The report is labelled as an import; the
   * file's figures are the founder's own records, never shown as connected-account data.
   */
  async replayHistory(actor: Actor, input: PerformanceImport): Promise<IntelReportView> {
    let rows: string[][];
    try {
      rows =
        input.format === 'csv' ? parseCsv(input.content) : readXlsx(decodeBase64(input.content));
    } catch (err) {
      if (err instanceof XlsxError)
        throw new AppException(ErrorCode.VALIDATION_FAILED, err.message);
      throw err;
    }
    const { campaigns, range, errors } = campaignsFromPerformanceTable(rows);
    if (!campaigns.length || !range)
      throw new AppException(
        ErrorCode.VALIDATION_FAILED,
        errors[0] ? `Row ${String(errors[0].row)}: ${errors[0].message}` : 'No campaigns found.',
      );
    const analysis = await this.mediaBuying.analyze(actor, 7);
    return this.analyse(actor, {
      campaigns,
      range,
      mock: false,
      targets: analysis.targets,
      source: 'historical_import',
      label: input.label,
      audit: { label: input.label, rowErrors: errors.length, campaigns: campaigns.length },
    });
  }

  private async createMany(
    actor: Actor,
    entries: ExpertiseInput[],
    source: 'manual' | 'import',
  ): Promise<ExpertiseView[]> {
    await this.expertise(actor); // seed first so starters are not re-added later
    const rows = await this.db.tx(actor, async (tx) => {
      const rows = await tx
        .insert(expertiseEntries)
        .values(
          entries.map((e) => ({
            companyId: actor.companyId,
            ...this.columns(e),
            source,
            createdBy: actor.userId,
          })),
        )
        .returning();
      await tx.insert(expertiseRevisions).values(
        rows.map((r) => ({
          companyId: actor.companyId,
          entryId: r.id,
          version: 1,
          snapshot: entryInput(r),
          changedBy: actor.userId,
        })),
      );
      await this.audit.record(
        tx,
        {
          action: source === 'import' ? 'intel.expertise_import' : 'intel.expertise_create',
          companyId: actor.companyId,
          actorUserId: actor.userId,
          targetType: 'expertise',
          ...(rows.length === 1 && rows[0] ? { targetId: rows[0].id } : {}),
          metadata: { count: rows.length },
        },
        actor.meta,
      );
      return rows;
    });
    const all = await this.expertise(actor);
    return all.filter((v) => rows.some((r) => r.id === v.id));
  }

  async updateExpertise(
    actor: Actor,
    id: string,
    version: number,
    input: ExpertiseInput,
  ): Promise<ExpertiseView> {
    await this.db.tx(actor, async (tx) => {
      const [r] = await tx
        .update(expertiseEntries)
        .set({ ...this.columns(input), version: version + 1, updatedAt: new Date() })
        .where(
          and(
            eq(expertiseEntries.id, id),
            eq(expertiseEntries.companyId, actor.companyId),
            eq(expertiseEntries.version, version),
          ),
        )
        .returning();
      if (!r) {
        const [exists] = await tx
          .select({ id: expertiseEntries.id })
          .from(expertiseEntries)
          .where(and(eq(expertiseEntries.id, id), eq(expertiseEntries.companyId, actor.companyId)));
        throw exists
          ? new AppException(
              ErrorCode.CONFLICT,
              'The entry was changed by someone else. Reload it.',
            )
          : this.notFound();
      }
      await tx.insert(expertiseRevisions).values({
        companyId: actor.companyId,
        entryId: id,
        version: r.version,
        snapshot: input,
        changedBy: actor.userId,
      });
      await this.audit.record(
        tx,
        {
          action: 'intel.expertise_update',
          companyId: actor.companyId,
          actorUserId: actor.userId,
          targetType: 'expertise',
          targetId: id,
          metadata: { version: r.version },
        },
        actor.meta,
      );
    });
    const v = (await this.expertise(actor)).find((e) => e.id === id);
    if (!v) throw this.notFound();
    return v;
  }

  async deleteExpertise(actor: Actor, id: string): Promise<void> {
    await this.db.tx(actor, async (tx) => {
      const [r] = await tx
        .delete(expertiseEntries)
        .where(and(eq(expertiseEntries.id, id), eq(expertiseEntries.companyId, actor.companyId)))
        .returning();
      if (!r) throw this.notFound();
      await tx.insert(expertiseRevisions).values({
        companyId: actor.companyId,
        entryId: id,
        version: r.version + 1,
        snapshot: { deleted: true, title: r.title },
        changedBy: actor.userId,
      });
      await this.audit.record(
        tx,
        {
          action: 'intel.expertise_delete',
          companyId: actor.companyId,
          actorUserId: actor.userId,
          targetType: 'expertise',
          targetId: id,
          metadata: { title: r.title },
        },
        actor.meta,
      );
    });
  }

  async revisions(
    actor: { companyId: string; userId: string },
    id: string,
  ): Promise<ExpertiseRevisionView[]> {
    const rows = await this.db.tx(actor, (tx) =>
      tx
        .select()
        .from(expertiseRevisions)
        .where(
          and(
            eq(expertiseRevisions.companyId, actor.companyId),
            eq(expertiseRevisions.entryId, id),
          ),
        )
        .orderBy(desc(expertiseRevisions.version)),
    );
    if (!rows.length) throw this.notFound();
    return rows.map((r) => ({
      version: r.version,
      entry: r.snapshot as unknown as ExpertiseInput,
      changedBy: r.changedBy,
      changedAt: r.changedAt.toISOString(),
    }));
  }

  // ---- settings ------------------------------------------------------------------------------
  async settings(actor: { companyId: string; userId: string }): Promise<IntelSettings> {
    const [r] = await this.db.tx(actor, (tx) =>
      tx
        .select()
        .from(intelligenceSettings)
        .where(eq(intelligenceSettings.companyId, actor.companyId)),
    );
    return { grossMarginPct: r?.grossMarginPct ?? null };
  }

  async updateSettings(actor: Actor, input: IntelSettings): Promise<IntelSettings> {
    await this.db.tx(actor, async (tx) => {
      await tx
        .insert(intelligenceSettings)
        .values({ companyId: actor.companyId, grossMarginPct: input.grossMarginPct })
        .onConflictDoUpdate({
          target: intelligenceSettings.companyId,
          set: { grossMarginPct: input.grossMarginPct, updatedAt: new Date() },
        });
      await this.audit.record(
        tx,
        {
          action: 'intel.settings_update',
          companyId: actor.companyId,
          actorUserId: actor.userId,
          targetType: 'company',
          targetId: actor.companyId,
          metadata: { grossMarginPct: input.grossMarginPct },
        },
        actor.meta,
      );
    });
    return input;
  }

  // ---- reports -------------------------------------------------------------------------------
  /** Analyses the period, stores the report (immutable evidence) and returns it. */
  async run(actor: Actor, days: number): Promise<IntelReportView> {
    const analysis = await this.mediaBuying.analyze(actor, days);
    const { range } = analysis;
    const conv = await this.crm.conversion(actor, range);
    const crmBy = new Map<string, FunnelCounts>();
    for (const r of conv.byCampaign)
      if (r.platform && r.externalCampaignId)
        crmBy.set(`${r.platform}:${r.externalCampaignId}`, r.counts);
    const rows = await this.integrations.insights(actor, range);
    const totals = new Map<string, MetricTotals>();
    for (const r of rows) {
      const k = `${r.connectionId}:${r.campaignId}`;
      totals.set(k, addTotals(totals.get(k) ?? emptyTotals(), r));
    }
    const campaigns: IntelCampaign[] = analysis.campaigns.map((c) => ({
      platform: c.platform,
      campaignId: c.campaignId,
      campaignName: c.campaignName,
      objective: c.objective,
      currency: c.currency,
      mock: c.mock,
      dailyBudgetMicros: c.dailyBudgetMicros,
      totals: totals.get(`${c.connectionId}:${c.campaignId}`) ?? emptyTotals(),
      crm: crmBy.get(`${c.platform}:${c.campaignId}`) ?? null,
      fatigue: c.fatigue,
      audiences: c.audiences,
    }));
    return this.analyse(actor, {
      campaigns,
      range,
      mock: analysis.mock,
      targets: analysis.targets,
      source: 'live',
      label: '',
      audit: { days },
    });
  }

  /**
   * Runs the engine over campaigns (live, or replayed from an uploaded file) and stores the report
   * as immutable evidence.
   */
  private async analyse(
    actor: Actor,
    input: {
      campaigns: IntelCampaign[];
      range: { from: string; to: string };
      mock: boolean;
      targets: IntelInput['targets'];
      source: 'live' | 'historical_import';
      label: string;
      audit: Record<string, unknown>;
    },
  ): Promise<IntelReportView> {
    const { campaigns, range } = input;
    const [expertise, settings, history, profile] = await Promise.all([
      this.expertise(actor),
      this.settings(actor),
      this.db.tx(actor, (tx) =>
        tx
          .select({
            category: decisions.category,
            action: decisions.action,
            outcome: decisions.outcome,
          })
          .from(decisions)
          .where(eq(decisions.companyId, actor.companyId)),
      ),
      this.resources
        .getSingleton({ ...actor, permissions: [Permission.COMPANY_READ] }, 'company_profile')
        .catch(() => null),
    ]);
    const industry = typeof profile?.data.industry === 'string' ? profile.data.industry : null;
    const recommendations = buildRecommendations({
      campaigns,
      targets: input.targets,
      grossMarginPct: settings.grossMarginPct,
      industry,
      expertise,
      reliability: reliabilityOf([
        ...history,
        ...feedbackAsOutcomes(await this.latestFeedback(actor)),
      ]),
    });
    const body = {
      campaigns: campaigns.length,
      economics: campaigns
        .filter(
          (c) =>
            c.objective &&
            ['lead_generation', 'sales', 'retargeting', 'app_installs'].includes(c.objective),
        )
        .map((c) => ({
          platform: c.platform,
          campaignId: c.campaignId,
          campaignName: c.campaignName,
          objective: c.objective,
          currency: c.currency,
          e: economics(c.totals, c.crm, settings.grossMarginPct),
        })),
      recommendations,
      inputs: {
        industry,
        grossMarginPct: settings.grossMarginPct,
        targets: input.targets,
        expertise: expertise.length,
        decisions: history.length,
      },
    };
    const report = await this.db.tx(actor, async (tx) => {
      const [r] = await tx
        .insert(intelligenceReports)
        .values({
          companyId: actor.companyId,
          createdBy: actor.userId,
          rangeFrom: range.from,
          rangeTo: range.to,
          mock: input.mock,
          source: input.source,
          label: input.label,
          body,
        })
        .returning();
      if (!r) throw new Error('insert failed');
      await this.audit.record(
        tx,
        {
          action: 'intel.report_run',
          companyId: actor.companyId,
          actorUserId: actor.userId,
          targetType: 'intelligence_report',
          targetId: r.id,
          metadata: {
            ...input.audit,
            source: input.source,
            recommendations: recommendations.length,
            mock: input.mock,
          },
        },
        actor.meta,
      );
      return r;
    });
    return this.reportView(report);
  }

  private reportView(r: typeof intelligenceReports.$inferSelect): IntelReportView {
    const b = r.body as unknown as Pick<
      IntelReportView,
      'campaigns' | 'economics' | 'recommendations'
    >;
    return {
      id: r.id,
      range: { from: r.rangeFrom, to: r.rangeTo },
      createdAt: r.createdAt.toISOString(),
      createdBy: r.createdBy,
      mock: r.mock,
      source: r.source,
      label: r.label,
      campaigns: b.campaigns,
      economics: b.economics,
      recommendations: b.recommendations.map(withIntelExplanation),
    };
  }

  async reports(actor: { companyId: string; userId: string }): Promise<IntelReportSummary[]> {
    const rows = await this.db.tx(actor, (tx) =>
      tx
        .select()
        .from(intelligenceReports)
        .where(eq(intelligenceReports.companyId, actor.companyId))
        .orderBy(desc(intelligenceReports.createdAt))
        .limit(50),
    );
    return rows.map((r) => ({
      id: r.id,
      range: { from: r.rangeFrom, to: r.rangeTo },
      createdAt: r.createdAt.toISOString(),
      recommendations: ((r.body as { recommendations?: unknown[] }).recommendations ?? []).length,
      mock: r.mock,
      source: r.source,
      label: r.label,
    }));
  }

  async report(actor: { companyId: string; userId: string }, id: string): Promise<IntelReportView> {
    const [r] = await this.db.tx(actor, (tx) =>
      tx
        .select()
        .from(intelligenceReports)
        .where(
          and(eq(intelligenceReports.id, id), eq(intelligenceReports.companyId, actor.companyId)),
        ),
    );
    if (!r) throw this.notFound();
    const view = this.reportView(r);
    const latest = new Map(
      (await this.latestFeedback(actor, r.id)).map((f) => [f.recommendationKey, f]),
    );
    view.recommendations = view.recommendations.map((rec) => {
      const f = latest.get(rec.key);
      return f ? { ...rec, feedback: f } : rec;
    });
    return view;
  }

  // ---- founder feedback on recommendations (Phase 23) ---------------------------------------
  private feedbackView(r: typeof recommendationFeedback.$inferSelect): RecommendationFeedbackView {
    return {
      id: r.id,
      reportId: r.reportId,
      recommendationKey: r.recommendationKey,
      category: r.category,
      action: r.action,
      verdict: r.verdict,
      correctedAction: r.correctedAction,
      reasoning: r.reasoning,
      version: r.version,
      createdBy: r.createdBy,
      createdAt: r.createdAt.toISOString(),
    };
  }

  /** Latest version per recommendation key (optionally for one report). */
  private async latestFeedback(
    actor: { companyId: string; userId: string },
    reportId?: string,
  ): Promise<RecommendationFeedbackView[]> {
    const rows = await this.db.tx(actor, (tx) =>
      tx
        .selectDistinctOn([recommendationFeedback.recommendationKey])
        .from(recommendationFeedback)
        .where(
          and(
            eq(recommendationFeedback.companyId, actor.companyId),
            reportId ? eq(recommendationFeedback.reportId, reportId) : undefined,
          ),
        )
        .orderBy(recommendationFeedback.recommendationKey, desc(recommendationFeedback.version)),
    );
    return rows.map((r) => this.feedbackView(r));
  }

  /**
   * Records the founder's verdict on a recommendation as a new version (earlier versions stay).
   * The latest verdict joins the track record that scales future recommendations.
   */
  async addFeedback(
    actor: Actor,
    reportId: string,
    input: RecommendationFeedbackInput,
  ): Promise<RecommendationFeedbackView> {
    const report = await this.report(actor, reportId);
    const rec = report.recommendations.find((x) => x.key === input.recommendationKey);
    if (!rec)
      throw new AppException(ErrorCode.NOT_FOUND, 'Recommendation not found in this report.');
    const row = await this.db.tx(actor, async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${`${actor.companyId}:fb:${rec.key}`}, 23))`,
      );
      const [last] = await tx
        .select({ v: recommendationFeedback.version })
        .from(recommendationFeedback)
        .where(
          and(
            eq(recommendationFeedback.companyId, actor.companyId),
            eq(recommendationFeedback.recommendationKey, rec.key),
          ),
        )
        .orderBy(desc(recommendationFeedback.version))
        .limit(1);
      const [r] = await tx
        .insert(recommendationFeedback)
        .values({
          companyId: actor.companyId,
          reportId,
          recommendationKey: rec.key,
          category: rec.category,
          action: rec.action,
          verdict: input.verdict,
          correctedAction: input.correctedAction ?? '',
          reasoning: input.reasoning,
          version: (last?.v ?? 0) + 1,
          createdBy: actor.userId,
        })
        .returning();
      if (!r) throw new Error('insert failed');
      await this.audit.record(
        tx,
        {
          action: 'intel.recommendation_feedback',
          companyId: actor.companyId,
          actorUserId: actor.userId,
          targetType: 'intelligence_report',
          targetId: reportId,
          metadata: { key: rec.key, verdict: input.verdict, version: r.version },
        },
        actor.meta,
      );
      return r;
    });
    return this.feedbackView(row);
  }

  async feedbackHistory(
    actor: { companyId: string; userId: string },
    reportId: string,
  ): Promise<RecommendationFeedbackView[]> {
    await this.report(actor, reportId);
    const rows = await this.db.tx(actor, (tx) =>
      tx
        .select()
        .from(recommendationFeedback)
        .where(
          and(
            eq(recommendationFeedback.companyId, actor.companyId),
            eq(recommendationFeedback.reportId, reportId),
          ),
        )
        .orderBy(recommendationFeedback.recommendationKey, desc(recommendationFeedback.version)),
    );
    return rows.map((r) => this.feedbackView(r));
  }

  /** Recommendation accuracy over time: judged decisions and founder verdicts per month. */
  async accuracy(actor: { companyId: string; userId: string }): Promise<AccuracyMonth[]> {
    const [dec, fb] = await this.db.tx(actor, (tx) =>
      Promise.all([
        tx
          .select({
            month: sql<string>`to_char(date_trunc('month', ${decisions.reviewAt}), 'YYYY-MM')`,
            outcome: decisions.outcome,
            n: sql<number>`count(*)::int`,
          })
          .from(decisions)
          .where(
            and(
              eq(decisions.companyId, actor.companyId),
              sql`${decisions.outcome} <> 'pending'`,
              sql`${decisions.reviewAt} > now() - interval '12 months'`,
            ),
          )
          .groupBy(sql`1`, decisions.outcome),
        tx
          .select({
            month: sql<string>`to_char(date_trunc('month', ${recommendationFeedback.createdAt}), 'YYYY-MM')`,
            verdict: recommendationFeedback.verdict,
            n: sql<number>`count(*)::int`,
          })
          .from(recommendationFeedback)
          .where(
            and(
              eq(recommendationFeedback.companyId, actor.companyId),
              sql`${recommendationFeedback.createdAt} > now() - interval '12 months'`,
            ),
          )
          .groupBy(sql`1`, recommendationFeedback.verdict),
      ]),
    );
    const months = new Map<string, Omit<AccuracyMonth, 'successRate' | 'agreementRate'>>();
    const get = (m: string) => {
      let v = months.get(m);
      if (!v) {
        v = {
          month: m,
          decisions: { success: 0, failure: 0, inconclusive: 0 },
          feedback: { agree: 0, partly: 0, disagree: 0 },
        };
        months.set(m, v);
      }
      return v;
    };
    for (const d of dec) if (d.outcome !== 'pending') get(d.month).decisions[d.outcome] += d.n;
    for (const f of fb) get(f.month).feedback[f.verdict] += f.n;
    return [...months.values()].sort((a, b) => a.month.localeCompare(b.month)).map(accuracyRates);
  }

  // ---- decision journal ----------------------------------------------------------------------
  async decisionsList(actor: { companyId: string; userId: string }): Promise<DecisionView[]> {
    const rows = await this.db.tx(actor, (tx) =>
      tx
        .select()
        .from(decisions)
        .where(eq(decisions.companyId, actor.companyId))
        .orderBy(desc(decisions.decidedAt))
        .limit(500),
    );
    return rows.map(decisionView);
  }

  /** Records a decision with its measured baseline; the outcome is judged after the review window. */
  async decide(actor: Actor, input: DecisionCreate): Promise<DecisionView> {
    const now = new Date();
    const window = Math.min(input.reviewAfterDays, 30);
    const base = await this.measure(actor, input, {
      from: iso(new Date(now.getTime() - window * DAY_MS)),
      to: iso(new Date(now.getTime() - DAY_MS)),
    });
    const row = await this.db.tx(actor, async (tx) => {
      if (input.reportId) {
        const [rep] = await tx
          .select({ id: intelligenceReports.id })
          .from(intelligenceReports)
          .where(
            and(
              eq(intelligenceReports.id, input.reportId),
              eq(intelligenceReports.companyId, actor.companyId),
            ),
          );
        if (!rep) throw this.notFound();
      }
      if (input.expertiseIds.length) {
        const known = await tx
          .select({ id: expertiseEntries.id })
          .from(expertiseEntries)
          .where(eq(expertiseEntries.companyId, actor.companyId));
        const ids = new Set(known.map((k) => k.id));
        if (!input.expertiseIds.every((i) => ids.has(i)))
          throw new AppException(ErrorCode.VALIDATION_FAILED, 'Unknown expertise entry.');
      }
      const [r] = await tx
        .insert(decisions)
        .values({
          companyId: actor.companyId,
          category: input.category,
          action: input.action,
          title: input.title,
          rationale: input.rationale,
          platform: input.platform ?? null,
          campaignId: input.campaignId ?? null,
          campaignName: input.campaignName ?? null,
          kpi: input.kpi,
          expected: input.expected,
          reviewAfterDays: input.reviewAfterDays,
          reportId: input.reportId ?? null,
          recommendationKey: input.recommendationKey ?? null,
          expertiseIds: [...new Set(input.expertiseIds)],
          decidedBy: actor.userId,
          decidedAt: now,
          reviewAt: new Date(now.getTime() + input.reviewAfterDays * DAY_MS),
          baseline: base.value,
          mock: base.mock,
        })
        .returning();
      if (!r) throw new Error('insert failed');
      await this.jobs.enqueue(tx, {
        companyId: actor.companyId,
        kind: DECISION_REVIEW_JOB,
        targetId: r.id,
        runAt: r.reviewAt,
      });
      await this.audit.record(
        tx,
        {
          action: 'intel.decision_record',
          companyId: actor.companyId,
          actorUserId: actor.userId,
          targetType: 'decision',
          targetId: r.id,
          metadata: {
            category: input.category,
            action: input.action,
            kpi: input.kpi,
            baseline: base.value,
          },
        },
        actor.meta,
      );
      return r;
    });
    return decisionView(row);
  }

  /** Manual verdict (for example when the data cannot show the effect). Always audited. */
  async setOutcome(
    actor: Actor,
    id: string,
    input: { outcome: Exclude<DecisionOutcome, 'pending'>; note: string },
  ): Promise<DecisionView> {
    return this.db.tx(actor, async (tx) => {
      const [r] = await tx
        .update(decisions)
        .set({ outcome: input.outcome, outcomeNote: input.note, judgedBy: 'manual' })
        .where(and(eq(decisions.id, id), eq(decisions.companyId, actor.companyId)))
        .returning();
      if (!r) throw this.notFound();
      await this.jobs.cancel(tx, id, [DECISION_REVIEW_JOB]);
      await this.audit.record(
        tx,
        {
          action: 'intel.decision_outcome',
          companyId: actor.companyId,
          actorUserId: actor.userId,
          targetType: 'decision',
          targetId: id,
          metadata: { outcome: input.outcome, judgedBy: 'manual' },
        },
        actor.meta,
      );
      return decisionView(r);
    });
  }

  /** Pending decisions whose review date has passed (for the daily action plan). */
  async dueCount(actor: { companyId: string; userId: string }): Promise<number> {
    const rows = await this.db.tx(actor, (tx) =>
      tx
        .select({ id: decisions.id })
        .from(decisions)
        .where(
          and(
            eq(decisions.companyId, actor.companyId),
            eq(decisions.outcome, 'pending'),
            lte(decisions.reviewAt, new Date()),
          ),
        )
        .limit(1000),
    );
    return rows.length;
  }

  /** Judges every pending decision of the company whose review date has passed. */
  async reviewDue(actor: Actor): Promise<{ judged: number }> {
    const due = await this.db.tx(actor, (tx) =>
      tx
        .select()
        .from(decisions)
        .where(
          and(
            eq(decisions.companyId, actor.companyId),
            eq(decisions.outcome, 'pending'),
            lte(decisions.reviewAt, new Date()),
          ),
        ),
    );
    for (const d of due) await this.judge(actor, d);
    return { judged: due.length };
  }

  private async reviewJob(job: Job): Promise<void> {
    const actor: Actor = { companyId: job.companyId, userId: '', meta: SYSTEM_META };
    const [d] = await this.db.tx(actor, (tx) =>
      tx
        .select()
        .from(decisions)
        .where(and(eq(decisions.id, job.targetId), eq(decisions.companyId, job.companyId))),
    );
    if (d && d.outcome === 'pending') await this.judge(actor, d);
  }

  private async judge(actor: Actor, d: DecisionRow): Promise<void> {
    const after = await this.measure(
      actor,
      {
        platform: d.platform ?? undefined,
        campaignId: d.campaignId ?? undefined,
        kpi: d.kpi as KpiId,
      },
      {
        from: iso(d.decidedAt),
        to: iso(new Date(d.decidedAt.getTime() + (d.reviewAfterDays - 1) * DAY_MS)),
      },
    );
    const verdict = judgeOutcome(d.expected, d.baseline, after.value);
    await this.db.tx(actor, async (tx) => {
      const [r] = await tx
        .update(decisions)
        .set({
          after: after.value,
          changePct: verdict.changePct,
          outcome: verdict.outcome,
          judgedBy: 'auto',
        })
        .where(and(eq(decisions.id, d.id), eq(decisions.outcome, 'pending')))
        .returning({ id: decisions.id });
      if (!r) return; // judged manually meanwhile
      await this.audit.record(
        tx,
        {
          action: 'intel.decision_outcome',
          companyId: actor.companyId,
          actorUserId: actor.userId || null,
          targetType: 'decision',
          targetId: d.id,
          metadata: { outcome: verdict.outcome, judgedBy: 'auto', changePct: verdict.changePct },
        },
        actor.meta,
      );
    });
  }

  /** KPI for one campaign (or the whole account) over a range, from stored ad insights. */
  private async measure(
    actor: { companyId: string; userId: string },
    q: { platform?: string | undefined; campaignId?: string | undefined; kpi: KpiId },
    range: { from: string; to: string },
  ): Promise<{ value: number | null; mock: boolean }> {
    const rows = (await this.integrations.insights(actor, range)).filter(
      (r) =>
        (!q.platform || r.platform === q.platform) &&
        (!q.campaignId || r.campaignId === q.campaignId),
    );
    if (!rows.length) return { value: null, mock: false };
    let t = emptyTotals();
    for (const r of rows) t = addTotals(t, r);
    const objective = rows[0]?.objective;
    const obj: Objective | null =
      objective && (OBJECTIVES as readonly string[]).includes(objective)
        ? (objective as Objective)
        : null;
    const v = computeKpis(t, obj)[q.kpi];
    return {
      value: v === null ? null : Math.round(v * 10000) / 10000,
      mock: rows.some((r) => r.mock),
    };
  }

  private notFound() {
    return new AppException(ErrorCode.NOT_FOUND, 'Not found.');
  }
}

function decodeBase64(v: string): Buffer {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(v))
    throw new AppException(ErrorCode.VALIDATION_FAILED, 'File content must be base64.');
  return Buffer.from(v, 'base64');
}
