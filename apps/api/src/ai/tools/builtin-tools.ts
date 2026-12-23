import { Injectable, OnModuleInit } from '@nestjs/common';
import { z } from 'zod';
import { describeObjective, OBJECTIVES, Permission } from '@amos/shared';
import { CompaniesService } from '../../companies/companies.service.js';
import { KnowledgeService } from '../../knowledge/knowledge.service.js';
import { BrandService } from '../../brand/brand.service.js';
import { ResourcesService } from '../../resources/resources.service.js';
import { ToolRegistry } from './tool-registry.js';
import type { ToolContext } from './tool.types.js';

/** Built-in tools. Each delegates to the normal service layer (RLS, validation, audit). */
@Injectable()
export class BuiltinTools implements OnModuleInit {
  constructor(
    private readonly registry: ToolRegistry,
    private readonly knowledge: KnowledgeService,
    private readonly companies: CompaniesService,
    private readonly brand: BrandService,
    private readonly resources: ResourcesService,
  ) {}

  onModuleInit(): void {
    for (const tool of this.definitions()) this.registry.register(tool);
  }

  private definitions() {
    const actor = (ctx: ToolContext) => ({
      companyId: ctx.companyId,
      userId: ctx.userId,
      meta: ctx.meta,
    });
    return [
      {
        name: 'knowledge_search',
        description: 'Search the company knowledge base. Returns excerpts with document ids.',
        input: z.strictObject({
          query: z.string().min(2).max(500),
          limit: z.number().int().min(1).max(10).default(5),
        }),
        permission: Permission.KNOWLEDGE_READ,
        risk: 'read' as const,
        run: async (ctx: ToolContext, i: { query: string; limit: number }) =>
          (await this.knowledge.search(actor(ctx), i.query, i.limit)).map((h) => ({
            documentId: h.documentId,
            title: h.title,
            excerpt: h.content.slice(0, 500),
          })),
      },
      {
        name: 'company_get_profile',
        description: 'Get the current company profile (name, locale, timezone, autonomy level).',
        input: z.strictObject({}),
        permission: Permission.COMPANY_READ,
        risk: 'read' as const,
        run: (ctx: ToolContext) => this.companies.profile(ctx.companyId, ctx.userId),
      },
      {
        name: 'brand_check_text',
        description:
          'Check a text against the company brand kit (banned terms, required phrases, disclaimer, tone limits).',
        input: z.strictObject({ text: z.string().min(1).max(20_000) }),
        permission: Permission.COMPANY_READ,
        risk: 'read' as const,
        run: (ctx: ToolContext, i: { text: string }) => this.brand.check(ctx, i.text),
      },
      {
        name: 'strategy_kpis_for_objective',
        description:
          'List the primary, secondary and misleading KPIs for a campaign objective. Use it before judging performance: never evaluate a campaign by a KPI that is misleading for its objective.',
        input: z.strictObject({ objective: z.enum(OBJECTIVES) }),
        permission: Permission.COMPANY_READ,
        risk: 'read' as const,
        run: (_ctx: ToolContext, i: { objective: (typeof OBJECTIVES)[number] }) =>
          Promise.resolve(describeObjective(i.objective)),
      },
      {
        name: 'research_list_competitors',
        description:
          'List the company competitor profiles (name, website, positioning, strengths).',
        input: z.strictObject({ limit: z.number().int().min(1).max(50).default(20) }),
        permission: Permission.COMPANY_READ,
        risk: 'read' as const,
        run: async (ctx: ToolContext, i: { limit: number }) =>
          (await this.resources.list(ctx, 'competitor', { limit: i.limit, status: 'active' })).map(
            (c) => ({ id: c.id, name: c.name, ...c.data }),
          ),
      },
      {
        name: 'knowledge_add_note',
        description: 'Add a note to the company knowledge base.',
        input: z.strictObject({
          title: z.string().min(1).max(200),
          content: z.string().min(1).max(20_000),
        }),
        permission: Permission.KNOWLEDGE_MANAGE,
        risk: 'write' as const,
        run: async (ctx: ToolContext, i: { title: string; content: string }) => {
          const doc = await this.knowledge.add(actor(ctx), {
            title: i.title,
            content: i.content,
            sourceType: 'manual',
          });
          return { documentId: doc.id, chunks: doc.chunkCount };
        },
      },
      {
        name: 'knowledge_delete_document',
        description: 'Permanently delete a knowledge document. Always requires human approval.',
        input: z.strictObject({ documentId: z.uuid() }),
        permission: Permission.KNOWLEDGE_MANAGE,
        risk: 'sensitive' as const,
        run: async (ctx: ToolContext, i: { documentId: string }) => {
          await this.knowledge.delete(actor(ctx), i.documentId);
          return { deleted: i.documentId };
        },
      },
    ];
  }
}
