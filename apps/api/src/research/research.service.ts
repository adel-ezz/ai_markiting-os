import { Injectable } from '@nestjs/common';
import {
  ErrorCode,
  Permission,
  type ResearchFetchRequest,
  type ResearchGenerateRequest,
  type ResourceRecord,
} from '@amos/shared';
import { AppException } from '../common/errors/app.exception.js';
import { AuditService } from '../audit/audit.service.js';
import { Db } from '../database/db.service.js';
import { KnowledgeService } from '../knowledge/knowledge.service.js';
import { ResourcesService, type ResourceActor } from '../resources/resources.service.js';
import { SafeFetcher, type FetchedPage } from '../security/safe-fetcher.js';
import { AiService } from '../ai/ai.service.js';

export interface FetchSummary {
  url: string;
  finalUrl: string;
  title: string;
  excerpt: string;
  bytes: number;
  fetchedAt: string;
  documentId: string | null;
}

/** Extracts "- bullet" / "1. item" lines from generated text as discrete findings. */
export function extractFindings(text: string, max = 10): string[] {
  return text
    .split('\n')
    .map((l) => /^\s*(?:[-*•]|\d+[.)])\s+(.+)$/.exec(l)?.[1]?.trim() ?? '')
    .filter((l) => l.length > 0)
    .map((l) => l.slice(0, 200))
    .slice(0, max);
}

/**
 * Market and competitor research. All outbound requests go through SafeFetcher (SSRF-safe,
 * restricted to the company's allow-listed domains); fetched pages are untrusted data and are
 * only ever passed to the AI wrapped as such (ADR-0014).
 */
@Injectable()
export class ResearchService {
  constructor(
    private readonly db: Db,
    private readonly audit: AuditService,
    private readonly fetcher: SafeFetcher,
    private readonly resources: ResourcesService,
    private readonly knowledge: KnowledgeService,
    private readonly ai: AiService,
  ) {}

  async allowedDomains(actor: ResourceActor): Promise<string[]> {
    const settings = await this.resources.getSingleton(actor, 'research_settings');
    const domains = (settings?.data as { allowedDomains?: string[] } | undefined)?.allowedDomains;
    return domains ?? [];
  }

  private async fetchAllowed(actor: ResourceActor, url: string): Promise<FetchedPage> {
    const allowed = await this.allowedDomains(actor);
    if (!allowed.length)
      throw new AppException(
        ErrorCode.URL_NOT_ALLOWED,
        'No research domains are allowed yet. Add domains in research settings first.',
      );
    try {
      const page = await this.fetcher.fetch(url, allowed);
      await this.recordFetch(actor, url, { ok: true, finalUrl: page.finalUrl, bytes: page.bytes });
      return page;
    } catch (err) {
      const code = err instanceof AppException ? err.code : ErrorCode.FETCH_FAILED;
      await this.recordFetch(actor, url, { ok: false, code });
      throw err;
    }
  }

  private recordFetch(actor: ResourceActor, url: string, metadata: Record<string, unknown>) {
    return this.db.tx({ companyId: actor.companyId, userId: actor.userId }, (tx) =>
      this.audit.record(
        tx,
        {
          action: 'research.fetch',
          companyId: actor.companyId,
          actorUserId: actor.userId,
          targetType: 'url',
          targetId: url.slice(0, 200),
          metadata,
        },
        actor.meta,
      ),
    );
  }

  async fetch(actor: ResourceActor, req: ResearchFetchRequest): Promise<FetchSummary> {
    const page = await this.fetchAllowed(actor, req.url);
    let documentId: string | null = null;
    if (req.saveToKnowledge && page.text.trim()) {
      const doc = await this.knowledge.add(actor, {
        title: (page.title || new URL(page.finalUrl).hostname).slice(0, 200),
        content: `Source: ${page.finalUrl}\nFetched: ${page.fetchedAt}\n\n${page.text}`,
        sourceType: 'research',
      });
      documentId = doc.id;
    }
    return {
      url: page.url,
      finalUrl: page.finalUrl,
      title: page.title,
      excerpt: page.text.slice(0, 1500),
      bytes: page.bytes,
      fetchedAt: page.fetchedAt,
      documentId,
    };
  }

  async generateReport(
    actor: ResourceActor,
    req: ResearchGenerateRequest,
  ): Promise<{ report: ResourceRecord; failedSources: { url: string; code: string }[] }> {
    if (!actor.permissions.includes(Permission.AI_USE))
      throw new AppException(ErrorCode.FORBIDDEN, 'Your role does not allow AI features.');
    const sources: { label: string; content: string }[] = [];
    const cited: { url: string; title: string; fetchedAt: string }[] = [];
    const failedSources: { url: string; code: string }[] = [];
    for (const url of [...new Set(req.urls)]) {
      try {
        const page = await this.fetchAllowed(actor, url);
        sources.push({
          label: 'web_page',
          content: `URL: ${page.finalUrl}\n${page.text.slice(0, 12_000)}`,
        });
        cited.push({
          url: page.finalUrl,
          title: page.title.slice(0, 300),
          fetchedAt: page.fetchedAt,
        });
      } catch (err) {
        failedSources.push({
          url,
          code: err instanceof AppException ? err.code : ErrorCode.FETCH_FAILED,
        });
      }
    }
    for (const id of [...new Set(req.competitorIds)]) {
      const c = await this.resources.get(actor, 'competitor', id);
      sources.push({
        label: 'competitor_profile',
        content: JSON.stringify({ name: c.name, ...c.data }),
      });
    }
    if (req.useKnowledge) {
      for (const hit of await this.knowledge.search(actor, req.subject, 5))
        sources.push({ label: 'company_knowledge', content: `${hit.title}\n${hit.content}` });
    }
    const out = await this.ai.generate(actor, {
      feature: 'research_report',
      instruction: [
        `Write a concise ${req.type} research report about: ${req.subject}.`,
        'Start with a 2–3 sentence summary, then list key findings as "- " bullet points.',
        'Only use the reference material; state clearly when evidence is missing.',
      ].join('\n'),
      sources,
    });
    const report = await this.resources.create(actor, 'research_report', {
      name: `${req.type}: ${req.subject}`.slice(0, 200),
      data: {
        type: req.type,
        subject: req.subject,
        summary: out.text.slice(0, 20_000),
        findings: extractFindings(out.text),
        sources: cited,
        generatedBy: { provider: out.provider, model: out.model, mock: out.mock },
      },
    });
    return { report, failedSources };
  }
}
