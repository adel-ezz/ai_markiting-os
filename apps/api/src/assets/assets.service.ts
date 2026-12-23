import { Inject, Injectable } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { and, desc, eq, sql } from 'drizzle-orm';
import { ErrorCode } from '@amos/shared';
import { AppException } from '../common/errors/app.exception.js';
import type { RequestMeta } from '../common/http/request-meta.js';
import { ENV, type Env } from '../config/env.js';
import { Db } from '../database/db.service.js';
import { assets } from '../database/schema/index.js';
import { AuditService } from '../audit/audit.service.js';
import { sanitizeFilename, sniffFileType } from './file-sniffer.js';
import { MalwareScanner } from './malware-scanner.js';
import { StorageAdapter } from './storage.adapter.js';

export interface AssetActor {
  companyId: string;
  userId: string;
  meta: RequestMeta;
}

export interface UploadInput {
  originalName: string;
  data: Buffer;
  tags?: string[];
  description?: string;
  source?: 'upload' | 'generated';
}

type AssetRow = typeof assets.$inferSelect;
/** Never expose the internal storage key. */
const publicView = (row: AssetRow): Omit<AssetRow, 'storageKey'> => {
  const rest: Partial<AssetRow> = { ...row };
  delete rest.storageKey;
  return rest as Omit<AssetRow, 'storageKey'>;
};

/**
 * Secure asset library: content sniffing against an allow-list, size and per-company quota limits,
 * malware scan before storage, server-generated storage keys, RLS-scoped metadata and audit.
 */
@Injectable()
export class AssetsService {
  constructor(
    private readonly db: Db,
    private readonly audit: AuditService,
    private readonly storage: StorageAdapter,
    private readonly scanner: MalwareScanner,
    @Inject(ENV) private readonly env: Env,
  ) {}

  async upload(actor: AssetActor, input: UploadInput) {
    if (input.data.length === 0)
      throw new AppException(ErrorCode.FILE_REJECTED, 'The file is empty.');
    if (input.data.length > this.env.ASSET_MAX_BYTES)
      throw new AppException(ErrorCode.PAYLOAD_TOO_LARGE, 'The file is too large.');
    const type = sniffFileType(input.data);
    if (!type)
      throw new AppException(
        ErrorCode.UNSUPPORTED_MEDIA_TYPE,
        'This file type is not allowed. Use PNG, JPEG, GIF, WebP, PDF, MP4, MOV, WebM, MP3, WAV, M4A or a font file.',
      );
    const verdict = await this.scanner.scan(input.data).catch(() => {
      throw new AppException(
        ErrorCode.SERVICE_UNAVAILABLE,
        'Malware scanning is unavailable; try again later.',
      );
    });
    if (verdict === 'infected') {
      await this.db.tx({ companyId: actor.companyId, userId: actor.userId }, (tx) =>
        this.audit.record(
          tx,
          {
            action: 'asset.rejected_malware',
            companyId: actor.companyId,
            actorUserId: actor.userId,
            outcome: 'failure',
            metadata: { scanner: this.scanner.name, size: input.data.length },
          },
          actor.meta,
        ),
      );
      throw new AppException(
        ErrorCode.FILE_REJECTED,
        'The file was rejected by the malware scanner.',
      );
    }

    const id = randomUUID();
    const storageKey = `${actor.companyId}/${id}`;
    return this.db.tx({ companyId: actor.companyId, userId: actor.userId }, async (tx) => {
      // Quota check under a per-company lock so parallel uploads cannot overshoot.
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtextextended(${'assets:' + actor.companyId}, 0))`,
      );
      const [usage] = await tx
        .select({ bytes: sql<string>`coalesce(sum(${assets.sizeBytes}), 0)` })
        .from(assets)
        .where(eq(assets.companyId, actor.companyId));
      if (Number(usage?.bytes ?? 0) + input.data.length > this.env.ASSET_COMPANY_QUOTA_BYTES)
        throw new AppException(ErrorCode.PAYLOAD_TOO_LARGE, 'The company storage quota is full.');
      await this.storage.put(storageKey, input.data);
      try {
        const [row] = await tx
          .insert(assets)
          .values({
            id,
            companyId: actor.companyId,
            filename: sanitizeFilename(input.originalName, type.ext),
            mimeType: type.mime,
            category: type.category,
            sizeBytes: input.data.length,
            sha256: createHash('sha256').update(input.data).digest('hex'),
            storageKey,
            scanStatus: verdict === 'clean' ? 'clean' : 'unscanned',
            source: input.source ?? 'upload',
            tags: input.tags ?? [],
            description: input.description ?? '',
            uploadedBy: actor.userId,
          })
          .returning();
        if (!row) throw new Error('asset insert returned no row');
        await this.audit.record(
          tx,
          {
            action: 'asset.upload',
            companyId: actor.companyId,
            actorUserId: actor.userId,
            targetType: 'asset',
            targetId: id,
            metadata: {
              mime: type.mime,
              size: input.data.length,
              scan: verdict,
              scanner: this.scanner.name,
            },
          },
          actor.meta,
        );
        return publicView(row);
      } catch (err) {
        await this.storage.delete(storageKey);
        throw err;
      }
    });
  }

  async list(actor: Omit<AssetActor, 'meta'>, category?: string) {
    const rows = await this.db.tx({ companyId: actor.companyId, userId: actor.userId }, (tx) =>
      tx
        .select()
        .from(assets)
        .where(
          and(
            eq(assets.companyId, actor.companyId),
            category ? eq(assets.category, category as AssetRow['category']) : undefined,
          ),
        )
        .orderBy(desc(assets.createdAt))
        .limit(500),
    );
    return rows.map(publicView);
  }

  private async find(actor: Omit<AssetActor, 'meta'>, id: string): Promise<AssetRow> {
    const [row] = await this.db.tx({ companyId: actor.companyId, userId: actor.userId }, (tx) =>
      tx
        .select()
        .from(assets)
        .where(and(eq(assets.id, id), eq(assets.companyId, actor.companyId)))
        .limit(1),
    );
    if (!row) throw new AppException(ErrorCode.NOT_FOUND, 'Asset not found.');
    return row;
  }

  async get(actor: Omit<AssetActor, 'meta'>, id: string) {
    return publicView(await this.find(actor, id));
  }

  async content(actor: Omit<AssetActor, 'meta'>, id: string) {
    const row = await this.find(actor, id);
    return { asset: publicView(row), data: await this.storage.get(row.storageKey) };
  }

  async update(
    actor: AssetActor,
    id: string,
    patch: { tags?: string[] | undefined; description?: string | undefined },
  ) {
    return this.db.tx({ companyId: actor.companyId, userId: actor.userId }, async (tx) => {
      const [row] = await tx
        .update(assets)
        .set({
          ...(patch.tags ? { tags: patch.tags } : {}),
          ...(patch.description !== undefined ? { description: patch.description } : {}),
        })
        .where(and(eq(assets.id, id), eq(assets.companyId, actor.companyId)))
        .returning();
      if (!row) throw new AppException(ErrorCode.NOT_FOUND, 'Asset not found.');
      await this.audit.record(
        tx,
        {
          action: 'asset.update',
          companyId: actor.companyId,
          actorUserId: actor.userId,
          targetType: 'asset',
          targetId: id,
        },
        actor.meta,
      );
      return publicView(row);
    });
  }

  async remove(actor: AssetActor, id: string): Promise<void> {
    const key = await this.db.tx(
      { companyId: actor.companyId, userId: actor.userId },
      async (tx) => {
        const [row] = await tx
          .delete(assets)
          .where(and(eq(assets.id, id), eq(assets.companyId, actor.companyId)))
          .returning();
        if (!row) throw new AppException(ErrorCode.NOT_FOUND, 'Asset not found.');
        await this.audit.record(
          tx,
          {
            action: 'asset.delete',
            companyId: actor.companyId,
            actorUserId: actor.userId,
            targetType: 'asset',
            targetId: id,
          },
          actor.meta,
        );
        return row.storageKey;
      },
    );
    await this.storage.delete(key);
  }
}
