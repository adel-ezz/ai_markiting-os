import { Injectable } from '@nestjs/common';
import {
  ErrorCode,
  Permission,
  type AdvisorRequest,
  type AdvisorResponse,
  type ResourceRecord,
  type ExpertiseView,
} from '@amos/shared';
import { AppException } from '../common/errors/app.exception.js';
import { AiService } from '../ai/ai.service.js';
import { AnalyticsService } from '../analytics/analytics.service.js';
import { metricsBrief } from '../analytics/reports.service.js';
import { KnowledgeService } from '../knowledge/knowledge.service.js';
import { ResourcesService } from '../resources/resources.service.js';
import { IntelligenceService } from './intelligence.service.js';
import { OptimizationService, type OptActor } from './optimization.service.js';

const DAY_MS = 86_400_000;
const iso = (d: Date) => d.toISOString().slice(0, 10);

const INSTRUCTIONS: Record<AdvisorRequest['mode'], string> = {
  strategy:
    'Act as a senior marketing strategist. Give a concise, prioritised strategy answer (max 8 bullet points) ' +
    'with the objective, audience, channels and the KPI that should judge success for each objective.',
  content:
    'Act as a senior content strategist and copywriter. Propose content angles and 3 short copy examples ' +
    'that follow the brand guidelines. Do not invent product claims, prices or offers.',
  ads:
    'Act as a senior media buyer. Give advertising recommendations (max 8 bullet points), each with the ' +
    'evidence from the metrics, the expected effect, and the risk. Judge each objective only by its primary KPIs. ' +
    'Any budget increase, activation or new spend must be marked "requires human approval".',
};

const COMMON =
  ' Ground every statement in the reference material; when the material is insufficient, say what data is missing ' +
  'instead of guessing. Prefer the founder expertise notes when they apply and cite them by name. ' +
  'If the metrics are marked synthetic, state clearly that the advice is illustrative only. Answer the question: ';

function entriesBrief(entries: ExpertiseView[]): string {
  return entries
    .map((e) => {
      const t = e.tags;
      const scope = [...t.platforms, ...t.objectives, ...t.industries, ...t.categories].join(', ');
      const bench = e.benchmark
        ? `\nBenchmark: ${e.benchmark.kpi} good at ${String(e.benchmark.good)}, poor at ${String(e.benchmark.poor)}`
        : '';
      const track = `${String(e.track.success)} succeeded, ${String(e.track.failure)} failed`;
      return `${e.kind} "${e.title}" (applies to ${scope || 'any'}; decisions citing it: ${track})\n${e.body}${bench}`;
    })
    .join('\n\n');
}

function expertiseBrief(notes: ResourceRecord[]): string {
  return notes
    .map((n) => {
      const d = n.data;
      const list = (v: unknown) => (Array.isArray(v) ? v.map(String).join(', ') : '');
      const str = (v: unknown, fallback = '') => (typeof v === 'string' ? v : fallback);
      return [
        `Note "${n.name}" (confidence ${str(d.confidence, 'medium')}; objectives ${list(d.objectives) || 'any'}; platforms ${list(d.platforms) || 'any'})`,
        `Situation: ${str(d.situation)}`,
        `Signals: ${list(d.signals)}`,
        `Action: ${str(d.action)}`,
        `Rationale: ${str(d.rationale)}`,
      ].join('\n');
    })
    .join('\n\n');
}

/**
 * AI advisor (ADR-0029): answers strategy, content and advertising questions grounded in the
 * company's own analytics, pending recommendations, founder expertise notes and knowledge base.
 * It produces text only; acting on advice goes through the normal approval workflow.
 */
@Injectable()
export class AdvisorService {
  constructor(
    private readonly ai: AiService,
    private readonly analytics: AnalyticsService,
    private readonly knowledge: KnowledgeService,
    private readonly resources: ResourcesService,
    private readonly optimization: OptimizationService,
    private readonly intelligence: IntelligenceService,
  ) {}

  async advise(actor: OptActor, req: AdvisorRequest): Promise<AdvisorResponse> {
    if (!actor.permissions.includes(Permission.AI_USE))
      throw new AppException(ErrorCode.FORBIDDEN, 'Using the AI advisor requires ai:use.');
    const reader = { companyId: actor.companyId, userId: actor.userId };
    const to = new Date();
    const range = { from: iso(new Date(to.getTime() - (req.days - 1) * DAY_MS)), to: iso(to) };
    const can = (p: Permission) => actor.permissions.includes(p);

    const overview = can(Permission.ANALYTICS_READ)
      ? await this.analytics.overview(reader, { ...range, compare: true })
      : null;
    const pending = can(Permission.CAMPAIGNS_READ)
      ? await this.optimization.list(reader, 'open')
      : [];
    const notes = can(Permission.ANALYTICS_READ)
      ? (
          await this.resources.list(
            { ...reader, permissions: actor.permissions },
            'expertise_note',
            { status: 'active', limit: 200 },
          )
        ).slice(0, 12)
      : [];
    // Phase 21 expertise base (ADR-0034): enabled entries not already present as notes.
    const noteNames = new Set(notes.map((n) => n.name.toLowerCase()));
    const entries = can(Permission.CAMPAIGNS_READ)
      ? (await this.intelligence.expertise(reader))
          .filter((e) => e.enabled && !noteNames.has(e.title.toLowerCase()))
          .slice(0, 12)
      : [];
    const hits = can(Permission.KNOWLEDGE_READ)
      ? await this.knowledge.search(reader, req.question, 4)
      : [];

    const sources: { label: string; content: string }[] = [];
    if (overview)
      sources.push({
        label: overview.mock ? 'metrics (SYNTHETIC mock data)' : 'metrics',
        content: overview.campaigns.length ? metricsBrief(overview) : 'No campaign data in range.',
      });
    if (pending.length)
      sources.push({
        label: 'pending_recommendations',
        content: pending
          .slice(0, 10)
          .map((r) => `${r.action} on ${r.campaignName}: ${r.rationale}`)
          .join('\n'),
      });
    if (notes.length) sources.push({ label: 'founder_expertise', content: expertiseBrief(notes) });
    if (entries.length)
      sources.push({ label: 'founder_expertise_base', content: entriesBrief(entries) });
    for (const h of hits) sources.push({ label: `knowledge:${h.title}`, content: h.content });

    const out = await this.ai.generate(actor, {
      feature: `advisor_${req.mode}`,
      instruction: `${INSTRUCTIONS[req.mode]}${COMMON}${req.question}`,
      sources,
      maxOutputTokens: 1_200,
    });
    return {
      mode: req.mode,
      text: out.text,
      provider: out.provider,
      model: out.model,
      mock: out.mock,
      dataMock: overview?.mock ?? false,
      brandCompliant: out.brand.compliant,
      grounding: {
        range,
        campaigns: overview?.campaigns.length ?? 0,
        pendingRecommendations: pending.length,
        expertiseNotes: [
          ...notes.map((n) => ({ id: n.id, name: n.name })),
          ...entries.map((e) => ({ id: e.id, name: e.title })),
        ],
        knowledge: hits.map((h) => ({ documentId: h.documentId, title: h.title })),
      },
      costMicros: out.usage.costMicros,
    };
  }
}
