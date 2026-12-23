import { Injectable } from '@nestjs/common';
import { and, desc, eq, ilike, sql } from 'drizzle-orm';
import {
  ErrorCode,
  getResourceKind,
  type Permission,
  type ResourceKindDef,
  type ResourceRecord,
} from '@amos/shared';
import { z } from 'zod';
import { AppException } from '../common/errors/app.exception.js';
import type { RequestMeta } from '../common/http/request-meta.js';
import { Db, type Tx } from '../database/db.service.js';
import { resources } from '../database/schema/index.js';
import { AuditService } from '../audit/audit.service.js';

export interface ResourceActor {
  companyId: string;
  userId: string;
  permissions: readonly Permission[];
  meta: RequestMeta;
}

export const createResourceSchema = z.object({
  name: z.string().trim().min(1).max(200),
  status: z.string().max(40).optional(),
  data: z.record(z.string(), z.unknown()).default({}),
});
export const updateResourceSchema = z
  .object({
    name: z.string().trim().min(1).max(200).optional(),
    status: z.string().max(40).optional(),
    data: z.record(z.string(), z.unknown()).optional(),
    version: z.number().int().min(1),
  })
  .refine((v) => v.name ?? v.status ?? v.data, { error: 'Nothing to update' });
export const putSingletonSchema = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  status: z.string().max(40).optional(),
  data: z.record(z.string(), z.unknown()),
  version: z.number().int().min(1).optional(),
});

type Row = typeof resources.$inferSelect;

const toRecord = (r: Row): ResourceRecord => ({
  id: r.id,
  kind: r.kind,
  name: r.name,
  status: r.status,
  data: r.data,
  version: r.version,
  createdBy: r.createdBy,
  updatedBy: r.updatedBy,
  createdAt: r.createdAt.toISOString(),
  updatedAt: r.updatedAt.toISOString(),
});

/**
 * Generic, kind-aware store for typed document resources (ADR-0012). Enforces per-kind
 * permissions, Zod data validation, status-transition rules (including approval-type
 * transitions), optimistic concurrency and audit — so modules only add their business logic.
 */
/**
 * Runs inside the update transaction before a status change is written; throws to block it.
 * Used for gates such as "a creative can only be approved after a passing QC review".
 */
export type TransitionGuard = (ctx: {
  tx: Tx;
  actor: ResourceActor;
  current: ResourceRecord;
  to: string;
  contentChanged: boolean;
}) => Promise<void>;

@Injectable()
export class ResourcesService {
  private readonly guards = new Map<string, TransitionGuard[]>();

  /** Registers a guard for transitions INTO `to` for a kind. */
  registerTransitionGuard(kind: string, to: string, guard: TransitionGuard): void {
    const key = `${kind}:${to}`;
    this.guards.set(key, [...(this.guards.get(key) ?? []), guard]);
  }

  constructor(
    private readonly db: Db,
    private readonly audit: AuditService,
  ) {}

  kind(kind: string): ResourceKindDef {
    const def = getResourceKind(kind);
    if (!def) throw new AppException(ErrorCode.NOT_FOUND, 'Unknown resource type.');
    return def;
  }

  private require(actor: { permissions: readonly Permission[] }, permission: Permission) {
    if (!actor.permissions.includes(permission))
      throw new AppException(ErrorCode.FORBIDDEN, 'Your role does not allow this action.');
  }

  private parseData(def: ResourceKindDef, data: unknown): Record<string, unknown> {
    const parsed = def.data.safeParse(data);
    if (!parsed.success)
      throw new AppException(
        ErrorCode.VALIDATION_FAILED,
        'Invalid resource data.',
        parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      );
    return parsed.data;
  }

  private checkStatus(
    def: ResourceKindDef,
    actor: ResourceActor,
    from: string | null,
    to: string,
  ): void {
    if (!def.statuses.includes(to))
      throw new AppException(ErrorCode.VALIDATION_FAILED, `Unknown status "${to}".`);
    if (from === to) return;
    if (from !== null && def.transitions && !(def.transitions[from] ?? []).includes(to))
      throw new AppException(
        ErrorCode.INVALID_STATUS_TRANSITION,
        `Cannot change status from "${from}" to "${to}".`,
      );
    if (from === null && to !== def.initialStatus && def.transitions)
      throw new AppException(
        ErrorCode.INVALID_STATUS_TRANSITION,
        `New items start as "${def.initialStatus}".`,
      );
    const extra = def.transitionPermissions?.[to];
    if (extra) this.require(actor, extra);
  }

  async list(
    actor: Omit<ResourceActor, 'meta'>,
    kind: string,
    q: { status?: string | undefined; q?: string | undefined; limit: number },
  ): Promise<ResourceRecord[]> {
    const def = this.kind(kind);
    this.require(actor, def.read);
    const rows = await this.db.tx({ companyId: actor.companyId, userId: actor.userId }, (tx) =>
      tx
        .select()
        .from(resources)
        .where(
          and(
            eq(resources.companyId, actor.companyId),
            eq(resources.kind, kind),
            q.status ? eq(resources.status, q.status) : undefined,
            q.q ? ilike(resources.name, `%${q.q.replace(/[%_\\]/g, '\\$&')}%`) : undefined,
          ),
        )
        .orderBy(desc(resources.updatedAt))
        .limit(q.limit),
    );
    return rows.map(toRecord);
  }

  async get(actor: Omit<ResourceActor, 'meta'>, kind: string, id: string): Promise<ResourceRecord> {
    const def = this.kind(kind);
    this.require(actor, def.read);
    const [row] = await this.db.tx({ companyId: actor.companyId, userId: actor.userId }, (tx) =>
      tx
        .select()
        .from(resources)
        .where(
          and(
            eq(resources.id, id),
            eq(resources.kind, kind),
            eq(resources.companyId, actor.companyId),
          ),
        )
        .limit(1),
    );
    if (!row) throw new AppException(ErrorCode.NOT_FOUND, 'Not found.');
    return toRecord(row);
  }

  async create(
    actor: ResourceActor,
    kind: string,
    input: z.infer<typeof createResourceSchema>,
    tx?: Tx,
  ): Promise<ResourceRecord> {
    const def = this.kind(kind);
    this.require(actor, def.write);
    if (def.singleton)
      throw new AppException(ErrorCode.CONFLICT, 'Use the singleton endpoint for this type.');
    const status = input.status ?? def.initialStatus;
    this.checkStatus(def, actor, null, status);
    const data = this.parseData(def, input.data);
    const run = async (t: Tx) => {
      const [row] = await t
        .insert(resources)
        .values({
          companyId: actor.companyId,
          kind,
          name: input.name,
          status,
          data,
          createdBy: actor.userId,
          updatedBy: actor.userId,
        })
        .returning();
      if (!row) throw new Error('insert returned no row');
      await this.record(t, actor, 'resource.create', row, { status });
      return toRecord(row);
    };
    return tx ? run(tx) : this.db.tx({ companyId: actor.companyId, userId: actor.userId }, run);
  }

  async update(
    actor: ResourceActor,
    kind: string,
    id: string,
    input: z.infer<typeof updateResourceSchema>,
  ): Promise<ResourceRecord> {
    const def = this.kind(kind);
    this.require(actor, def.write);
    return this.db.tx({ companyId: actor.companyId, userId: actor.userId }, async (tx) => {
      const [current] = await tx
        .select()
        .from(resources)
        .where(
          and(
            eq(resources.id, id),
            eq(resources.kind, kind),
            eq(resources.companyId, actor.companyId),
          ),
        )
        .limit(1)
        .for('update');
      if (!current) throw new AppException(ErrorCode.NOT_FOUND, 'Not found.');
      if (current.version !== input.version)
        throw new AppException(
          ErrorCode.VERSION_CONFLICT,
          'This item was changed by someone else. Reload and try again.',
          [{ path: 'version', message: `current version is ${current.version}` }],
        );
      const status = input.status ?? current.status;
      this.checkStatus(def, actor, current.status, status);
      if (status !== current.status)
        for (const guard of this.guards.get(`${kind}:${status}`) ?? [])
          await guard({
            tx,
            actor,
            current: toRecord(current),
            to: status,
            contentChanged: input.data !== undefined || input.name !== undefined,
          });
      const data = input.data
        ? this.parseData(def, { ...current.data, ...input.data })
        : current.data;
      const [row] = await tx
        .update(resources)
        .set({
          name: input.name ?? current.name,
          status,
          data,
          version: current.version + 1,
          updatedBy: actor.userId,
          updatedAt: sql`now()`,
        })
        .where(eq(resources.id, id))
        .returning();
      if (!row) throw new Error('update returned no row');
      await this.record(
        tx,
        actor,
        status !== current.status ? 'resource.status' : 'resource.update',
        row,
        { from: current.status, to: status, fields: input.data ? Object.keys(input.data) : [] },
      );
      return toRecord(row);
    });
  }

  async remove(actor: ResourceActor, kind: string, id: string): Promise<void> {
    const def = this.kind(kind);
    this.require(actor, def.write);
    await this.db.tx({ companyId: actor.companyId, userId: actor.userId }, async (tx) => {
      const [row] = await tx
        .delete(resources)
        .where(
          and(
            eq(resources.id, id),
            eq(resources.kind, kind),
            eq(resources.companyId, actor.companyId),
          ),
        )
        .returning();
      if (!row) throw new AppException(ErrorCode.NOT_FOUND, 'Not found.');
      await this.record(tx, actor, 'resource.delete', row, {});
    });
  }

  async getSingleton(
    actor: Omit<ResourceActor, 'meta'>,
    kind: string,
  ): Promise<ResourceRecord | null> {
    const def = this.kind(kind);
    this.require(actor, def.read);
    const [row] = await this.db.tx({ companyId: actor.companyId, userId: actor.userId }, (tx) =>
      tx
        .select()
        .from(resources)
        .where(
          and(
            eq(resources.companyId, actor.companyId),
            eq(resources.kind, kind),
            eq(resources.singleton, true),
          ),
        )
        .limit(1),
    );
    return row ? toRecord(row) : null;
  }

  async putSingleton(
    actor: ResourceActor,
    kind: string,
    input: z.infer<typeof putSingletonSchema>,
  ): Promise<ResourceRecord> {
    const def = this.kind(kind);
    if (!def.singleton) throw new AppException(ErrorCode.NOT_FOUND, 'Not a singleton type.');
    this.require(actor, def.write);
    return this.db.tx({ companyId: actor.companyId, userId: actor.userId }, async (tx) => {
      const [current] = await tx
        .select()
        .from(resources)
        .where(
          and(
            eq(resources.companyId, actor.companyId),
            eq(resources.kind, kind),
            eq(resources.singleton, true),
          ),
        )
        .limit(1)
        .for('update');
      if (current && input.version !== undefined && current.version !== input.version)
        throw new AppException(
          ErrorCode.VERSION_CONFLICT,
          'This item was changed by someone else.',
          [{ path: 'version', message: `current version is ${current.version}` }],
        );
      const status = input.status ?? current?.status ?? def.initialStatus;
      if (!def.statuses.includes(status))
        throw new AppException(ErrorCode.VALIDATION_FAILED, `Unknown status "${status}".`);
      const data = this.parseData(def, { ...(current?.data ?? {}), ...input.data });
      const name = input.name ?? current?.name ?? kind;
      const [row] = current
        ? await tx
            .update(resources)
            .set({
              name,
              status,
              data,
              version: current.version + 1,
              updatedBy: actor.userId,
              updatedAt: sql`now()`,
            })
            .where(eq(resources.id, current.id))
            .returning()
        : await tx
            .insert(resources)
            .values({
              companyId: actor.companyId,
              kind,
              name,
              status,
              data,
              singleton: true,
              createdBy: actor.userId,
              updatedBy: actor.userId,
            })
            .returning();
      if (!row) throw new Error('upsert returned no row');
      await this.record(tx, actor, current ? 'resource.update' : 'resource.create', row, {
        status,
      });
      return toRecord(row);
    });
  }

  private record(
    tx: Tx,
    actor: ResourceActor,
    action: string,
    row: Row,
    metadata: Record<string, unknown>,
  ) {
    return this.audit.record(
      tx,
      {
        action,
        companyId: actor.companyId,
        actorUserId: actor.userId,
        targetType: row.kind,
        targetId: row.id,
        metadata: { kind: row.kind, version: row.version, ...metadata },
      },
      actor.meta,
    );
  }
}
