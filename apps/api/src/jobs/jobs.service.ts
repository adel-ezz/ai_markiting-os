import {
  Inject,
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { and, eq, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import { ENV, type Env } from '../config/env.js';
import { Db, type Tx } from '../database/db.service.js';
import { scheduledJobs } from '../database/schema/index.js';

export type Job = typeof scheduledJobs.$inferSelect;
type Handler = (job: Job) => Promise<void>;

/**
 * Time-based work across tenants (ADR-0018). The queue holds identifiers only; due jobs are
 * claimed without tenant context (`FOR UPDATE SKIP LOCKED`, safe on several nodes) and each
 * handler then works inside the job's own company context. A crashed claim is retried after
 * 10 minutes. Handlers must be idempotent and re-check state.
 */
@Injectable()
export class JobsService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('Jobs');
  private readonly handlers = new Map<string, Handler>();
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private readonly db: Db,
    @Inject(ENV) private readonly env: Env,
  ) {}

  register(kind: string, handler: Handler): void {
    if (this.handlers.has(kind)) throw new Error(`Job handler already registered: ${kind}`);
    this.handlers.set(kind, handler);
  }

  onModuleInit(): void {
    if (this.env.NODE_ENV === 'test') return; // tests drive runDue() explicitly
    this.timer = setInterval(() => {
      this.runDue().catch((e: unknown) => {
        this.log.error(e);
      });
    }, 30_000);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    clearInterval(this.timer);
  }

  /** Enqueue (or reschedule) the single job of `kind` for `targetId`; call inside the tenant tx. */
  async enqueue(
    tx: Tx,
    job: { companyId: string; kind: string; targetId: string; runAt: Date },
  ): Promise<void> {
    await tx
      .insert(scheduledJobs)
      .values(job)
      .onConflictDoUpdate({
        target: [scheduledJobs.kind, scheduledJobs.targetId],
        set: { runAt: job.runAt, claimedAt: null },
      });
  }

  /** Enqueue only if no job of `kind` exists for `targetId` (keeps an existing schedule). */
  async ensure(
    tx: Tx,
    job: { companyId: string; kind: string; targetId: string; runAt: Date },
  ): Promise<void> {
    await tx
      .insert(scheduledJobs)
      .values(job)
      .onConflictDoNothing({ target: [scheduledJobs.kind, scheduledJobs.targetId] });
  }

  async cancel(tx: Tx, targetId: string, kinds: string[]): Promise<void> {
    await tx
      .delete(scheduledJobs)
      .where(and(eq(scheduledJobs.targetId, targetId), inArray(scheduledJobs.kind, kinds)));
  }

  async runDue(limit = 20): Promise<number> {
    const jobs = await this.db.tx({}, (tx) =>
      tx
        .update(scheduledJobs)
        .set({ claimedAt: sql`now()` })
        .where(
          inArray(
            scheduledJobs.id,
            tx
              .select({ id: scheduledJobs.id })
              .from(scheduledJobs)
              .where(
                and(
                  lte(scheduledJobs.runAt, sql`now()`),
                  or(
                    isNull(scheduledJobs.claimedAt),
                    lte(scheduledJobs.claimedAt, sql`now() - interval '10 minutes'`),
                  ),
                ),
              )
              .orderBy(scheduledJobs.runAt)
              .limit(limit)
              .for('update', { skipLocked: true }),
          ),
        )
        .returning(),
    );
    for (const job of jobs) {
      const handler = this.handlers.get(job.kind);
      try {
        if (handler) await handler(job);
        else this.log.warn(`No handler for job kind ${job.kind}`);
      } catch (err) {
        this.log.warn(`Job ${job.kind} for ${job.targetId} failed: ${String(err)}`);
      }
      // Delete only the claimed instance; a handler may have re-enqueued a new run time.
      await this.db.tx({}, (tx) =>
        tx
          .delete(scheduledJobs)
          .where(and(eq(scheduledJobs.id, job.id), lte(scheduledJobs.runAt, sql`now()`))),
      );
    }
    return jobs.length;
  }
}
