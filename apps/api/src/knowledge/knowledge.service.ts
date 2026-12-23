import { Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { and, desc, eq, isNull, ne, or, sql } from 'drizzle-orm';
import { ErrorCode, type CreateKnowledgeDocument } from '@amos/shared';
import { AppException } from '../common/errors/app.exception.js';
import type { RequestMeta } from '../common/http/request-meta.js';
import { Db } from '../database/db.service.js';
import { knowledgeChunks, knowledgeDocuments } from '../database/schema/index.js';
import { AuditService } from '../audit/audit.service.js';
import { chunkText, toSearchTerms } from './chunker.js';
import { cosine, HashingEmbedder, rrf, type Embedder } from './embedder.js';

/** Upper bound of chunks scored by vector similarity per query (keeps search O(bounded)). */
const VECTOR_SCAN_LIMIT = 5_000;
/** Minimum cosine similarity for a vector-only hit to count. */
const MIN_SIMILARITY = 0.12;

export interface KnowledgeActor {
  companyId: string;
  userId: string;
  meta: RequestMeta;
}

export interface KnowledgeHit {
  documentId: string;
  title: string;
  content: string;
  rank: number;
  /** Which retrievers matched: 'keyword', 'vector' or both. */
  matchedBy?: ('keyword' | 'vector')[];
}

/**
 * Centralised, company-scoped knowledge engine. Retrieval is PostgreSQL full-text search over
 * chunks (language-neutral 'simple' config for EN/AR); RLS guarantees a company only ever
 * retrieves its own knowledge (ADR-0011). Since Phase 16 search is hybrid: keyword (FTS) and
 * local-embedding similarity are fused with reciprocal-rank fusion (ADR-0029).
 */
@Injectable()
export class KnowledgeService {
  constructor(
    private readonly db: Db,
    private readonly audit: AuditService,
  ) {}

  readonly embedder: Embedder = new HashingEmbedder();

  async add(actor: KnowledgeActor, input: CreateKnowledgeDocument) {
    const chunks = chunkText(input.content);
    if (!chunks.length)
      throw new AppException(ErrorCode.VALIDATION_FAILED, 'Document has no content.');
    return this.db.tx({ companyId: actor.companyId, userId: actor.userId }, async (tx) => {
      const [doc] = await tx
        .insert(knowledgeDocuments)
        .values({
          companyId: actor.companyId,
          title: input.title,
          sourceType: input.sourceType,
          contentHash: createHash('sha256').update(input.content).digest('hex'),
          charCount: input.content.length,
          createdBy: actor.userId,
        })
        .returning();
      if (!doc) throw new Error('document insert returned no row');
      await tx.insert(knowledgeChunks).values(
        chunks.map((content, ordinal) => ({
          companyId: actor.companyId,
          documentId: doc.id,
          ordinal,
          content,
          embedding: this.embedder.embed(content),
          embeddingModel: this.embedder.model,
        })),
      );
      await this.audit.record(
        tx,
        {
          action: 'knowledge.add',
          companyId: actor.companyId,
          actorUserId: actor.userId,
          targetType: 'knowledge_document',
          targetId: doc.id,
          metadata: { chunks: chunks.length, sourceType: input.sourceType },
        },
        actor.meta,
      );
      return { ...doc, chunkCount: chunks.length };
    });
  }

  list(actor: Omit<KnowledgeActor, 'meta'>) {
    return this.db.tx({ companyId: actor.companyId, userId: actor.userId }, (tx) =>
      tx
        .select()
        .from(knowledgeDocuments)
        .where(eq(knowledgeDocuments.companyId, actor.companyId))
        .orderBy(desc(knowledgeDocuments.createdAt))
        .limit(200),
    );
  }

  async delete(actor: KnowledgeActor, documentId: string): Promise<void> {
    await this.db.tx({ companyId: actor.companyId, userId: actor.userId }, async (tx) => {
      const deleted = await tx
        .delete(knowledgeDocuments)
        .where(
          and(
            eq(knowledgeDocuments.companyId, actor.companyId),
            eq(knowledgeDocuments.id, documentId),
          ),
        )
        .returning({ id: knowledgeDocuments.id });
      if (!deleted.length)
        throw new AppException(ErrorCode.NOT_FOUND, 'Knowledge document not found.');
      await this.audit.record(
        tx,
        {
          action: 'knowledge.delete',
          companyId: actor.companyId,
          actorUserId: actor.userId,
          targetType: 'knowledge_document',
          targetId: documentId,
        },
        actor.meta,
      );
    });
  }

  async search(
    actor: Omit<KnowledgeActor, 'meta'>,
    query: string,
    limit: number,
  ): Promise<KnowledgeHit[]> {
    const terms = toSearchTerms(query);
    if (!terms.length) return [];
    const tsquery = terms.join(' | ');
    const queryVec = this.embedder.embed(query);
    return this.db.tx({ companyId: actor.companyId, userId: actor.userId }, async (tx) => {
      const q = sql`to_tsquery('simple', ${tsquery})`;
      const keyword = await tx
        .select({ id: knowledgeChunks.id })
        .from(knowledgeChunks)
        .where(
          and(
            eq(knowledgeChunks.companyId, actor.companyId),
            sql`${knowledgeChunks.searchVector} @@ ${q}`,
          ),
        )
        .orderBy(desc(sql`ts_rank(${knowledgeChunks.searchVector}, ${q})`))
        .limit(limit * 4);
      const candidates = await tx
        .select({ id: knowledgeChunks.id, embedding: knowledgeChunks.embedding })
        .from(knowledgeChunks)
        .where(
          and(
            eq(knowledgeChunks.companyId, actor.companyId),
            eq(knowledgeChunks.embeddingModel, this.embedder.model),
          ),
        )
        .orderBy(desc(knowledgeChunks.id))
        .limit(VECTOR_SCAN_LIMIT);
      const vector = candidates
        .map((c) => ({ id: c.id, score: c.embedding ? cosine(queryVec, c.embedding) : 0 }))
        .filter((c) => c.score >= MIN_SIMILARITY)
        .sort((a, b) => b.score - a.score)
        .slice(0, limit * 4)
        .map((c) => c.id);
      const keywordIds = keyword.map((k) => k.id);
      const fused = [...rrf([keywordIds, vector]).entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, limit);
      if (!fused.length) return [];
      const rows = await tx
        .select({
          id: knowledgeChunks.id,
          documentId: knowledgeChunks.documentId,
          title: knowledgeDocuments.title,
          content: knowledgeChunks.content,
        })
        .from(knowledgeChunks)
        .innerJoin(knowledgeDocuments, eq(knowledgeDocuments.id, knowledgeChunks.documentId))
        .where(
          and(
            eq(knowledgeChunks.companyId, actor.companyId),
            sql`${knowledgeChunks.id} in ${fused.map(([id]) => id)}`,
          ),
        );
      const byId = new Map(rows.map((r) => [r.id, r]));
      const kw = new Set(keywordIds);
      const vs = new Set(vector);
      return fused.flatMap(([id, score]) => {
        const r = byId.get(id);
        if (!r) return [];
        const matchedBy: ('keyword' | 'vector')[] = [];
        if (kw.has(id)) matchedBy.push('keyword');
        if (vs.has(id)) matchedBy.push('vector');
        return [
          { documentId: r.documentId, title: r.title, content: r.content, rank: score, matchedBy },
        ];
      });
    });
  }

  /** (Re)computes embeddings for chunks that have none or were embedded by another model. */
  async reindex(actor: KnowledgeActor): Promise<{ reindexed: number; model: string }> {
    return this.db.tx({ companyId: actor.companyId, userId: actor.userId }, async (tx) => {
      const stale = await tx
        .select({ id: knowledgeChunks.id, content: knowledgeChunks.content })
        .from(knowledgeChunks)
        .where(
          and(
            eq(knowledgeChunks.companyId, actor.companyId),
            or(
              isNull(knowledgeChunks.embeddingModel),
              ne(knowledgeChunks.embeddingModel, this.embedder.model),
            ),
          ),
        )
        .limit(20_000);
      for (const c of stale)
        await tx
          .update(knowledgeChunks)
          .set({ embedding: this.embedder.embed(c.content), embeddingModel: this.embedder.model })
          .where(and(eq(knowledgeChunks.companyId, actor.companyId), eq(knowledgeChunks.id, c.id)));
      await this.audit.record(
        tx,
        {
          action: 'knowledge.reindex',
          companyId: actor.companyId,
          actorUserId: actor.userId,
          targetType: 'company',
          targetId: actor.companyId,
          metadata: { reindexed: stale.length, model: this.embedder.model },
        },
        actor.meta,
      );
      return { reindexed: stale.length, model: this.embedder.model };
    });
  }
}
