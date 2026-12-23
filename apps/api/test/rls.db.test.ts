import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Db } from '../src/database/db.service.js';
import {
  aiConversations,
  aiUsage,
  approvals,
  auditEvents,
  knowledgeChunks,
  knowledgeDocuments,
  companies,
  memberships,
  scheduledJobs,
  secrets,
  users,
} from '../src/database/schema/index.js';
import { adminPool } from './helpers.js';

/**
 * Database-level tenant isolation tests. These bypass the HTTP layer entirely to prove that
 * PostgreSQL RLS isolates companies even if application code forgets a filter (ADR-0005).
 */
describe('PostgreSQL row-level security', () => {
  let pool: pg.Pool; // privileged verification connection
  let appPool: pg.Pool;
  let db: Db;
  const A = randomUUID();
  const B = randomUUID();
  let userA: string;

  const seed = async (companyId: string, userId: string) => {
    await db.tx({ companyId }, async (tx) => {
      await tx
        .insert(companies)
        .values({ id: companyId, name: 'T', slug: `rls-${companyId.slice(0, 13)}` });
      await tx.insert(memberships).values({ companyId, userId, role: 'company_owner' });
      await tx.insert(secrets).values({
        companyId,
        provider: 'meta',
        label: 'l',
        hint: '••••',
        keyVersion: 1,
        wrappedKey: Buffer.from('w'),
        ciphertext: Buffer.from('c'),
      });
      await tx.insert(auditEvents).values({ companyId, action: 'test.seed' });
    });
    // Phase 02 tables: knowledge, approvals and usage are tenant data; conversations are private.
    await db.tx({ companyId, userId }, async (tx) => {
      const [doc] = await tx
        .insert(knowledgeDocuments)
        .values({ companyId, title: 'd', sourceType: 'manual', contentHash: 'h', charCount: 1 })
        .returning();
      await tx
        .insert(knowledgeChunks)
        .values({ companyId, documentId: doc?.id ?? '', ordinal: 0, content: 'secret plan' });
      await tx.insert(approvals).values({
        companyId,
        requestedBy: userId,
        actionType: 'tool:x',
        payload: {},
        reason: 'r',
        expiresAt: new Date(Date.now() + 60_000),
      });
      await tx.insert(aiUsage).values({
        companyId,
        userId,
        provider: 'mock',
        model: 'm',
        feature: 'chat',
        inputTokens: 1,
        outputTokens: 1,
        costMicros: 1,
      });
      await tx.insert(aiConversations).values({ companyId, userId, title: 't' });
    });
  };

  beforeAll(async () => {
    pool = adminPool();
    appPool = new pg.Pool({ connectionString: process.env['DATABASE_URL'] });
    db = new Db(appPool);
    const mk = async () =>
      (
        await db.tx({}, (tx) =>
          tx
            .insert(users)
            .values({
              email: `rls-${randomUUID()}@example.test`,
              passwordHash: 'x',
              displayName: 'r',
            })
            .returning(),
        )
      )[0]?.id ?? '';
    userA = await mk();
    await seed(A, userA);
    await seed(B, await mk());
  });
  afterAll(async () => {
    await pool.end();
    await appPool.end();
  });

  it('application role is not superuser and cannot bypass RLS', async () => {
    const { rows } = await pool.query<{ rolsuper: boolean; rolbypassrls: boolean }>(
      "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = 'amos_app'",
    );
    expect(rows[0]).toEqual({ rolsuper: false, rolbypassrls: false });
  });

  it('sees only the current company rows', async () => {
    const res = await db.tx({ companyId: A }, async (tx) => ({
      companies: await tx.select().from(companies),
      memberships: await tx.select().from(memberships),
      secrets: await tx.select().from(secrets),
      audit: await tx.select().from(auditEvents),
    }));
    for (const rows of Object.values(res)) {
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.every((r) => ('companyId' in r ? r.companyId : r.id) === A)).toBe(true);
    }
  });

  it('isolates AI, knowledge and approval data by company, and conversations by user', async () => {
    const res = await db.tx({ companyId: A, userId: userA }, async (tx) => ({
      docs: await tx.select().from(knowledgeDocuments),
      chunks: await tx.select().from(knowledgeChunks),
      approvals: await tx.select().from(approvals),
      usage: await tx.select().from(aiUsage),
      conversations: await tx.select().from(aiConversations),
    }));
    for (const rows of Object.values(res)) {
      expect(rows).toHaveLength(1);
      expect(rows[0]?.companyId).toBe(A);
    }
    const otherUser = await db.tx({ companyId: A, userId: randomUUID() }, (tx) =>
      tx.select().from(aiConversations),
    );
    expect(otherUser).toHaveLength(0);
    await expect(
      db.tx({ companyId: A, userId: userA }, (tx) =>
        tx.insert(knowledgeChunks).values({
          companyId: B,
          documentId: res.docs[0]?.id ?? '',
          ordinal: 1,
          content: 'forged',
        }),
      ),
    ).rejects.toThrow();
    await expect(
      db.tx({ companyId: A, userId: userA }, (tx) =>
        tx.delete(aiUsage).where(eq(aiUsage.companyId, A)),
      ),
    ).rejects.toThrow();
  });

  it('fails closed without a tenant context', async () => {
    const counts = await db.tx({}, async (tx) => [
      (await tx.select().from(companies)).length,
      (await tx.select().from(memberships)).length,
      (await tx.select().from(secrets)).length,
      (await tx.select().from(auditEvents)).length,
    ]);
    expect(counts).toEqual([0, 0, 0, 0]);
  });

  it("a user context exposes only the user's own memberships and companies", async () => {
    const res = await db.tx({ userId: userA }, async (tx) => ({
      companies: await tx.select({ id: companies.id }).from(companies),
      secrets: await tx.select().from(secrets),
    }));
    expect(res.companies.map((c) => c.id)).toEqual([A]);
    expect(res.secrets).toHaveLength(0);
  });

  it('blocks cross-tenant writes', async () => {
    await expect(
      db.tx({ companyId: A }, (tx) =>
        tx.insert(secrets).values({
          companyId: B,
          provider: 'x',
          label: 'x',
          hint: 'x',
          keyVersion: 1,
          wrappedKey: Buffer.from('w'),
          ciphertext: Buffer.from('c'),
        }),
      ),
    ).rejects.toThrow();
    await expect(
      db.tx({ companyId: A }, (tx) =>
        tx.insert(auditEvents).values({ companyId: B, action: 'forged' }),
      ),
    ).rejects.toThrow();
    const updated = await db.tx({ companyId: A }, (tx) =>
      tx.update(companies).set({ name: 'pwned' }).where(eq(companies.id, B)).returning(),
    );
    expect(updated).toHaveLength(0);
    const deleted = await db.tx({ companyId: A }, (tx) =>
      tx.delete(secrets).where(eq(secrets.companyId, B)).returning(),
    );
    expect(deleted).toHaveLength(0);
  });

  it('cannot escape the application role from inside a transaction', async () => {
    // The app role lacks BYPASSRLS: disabling row_security makes RLS-protected queries error out.
    await expect(
      db.tx({ companyId: A }, async (tx) => {
        await tx.execute(sql`SET LOCAL row_security = off`);
        return tx.select().from(secrets);
      }),
    ).rejects.toThrow();
  });

  it('audit log is append-only for every role', async () => {
    await expect(
      db.tx({ companyId: A }, (tx) =>
        tx.update(auditEvents).set({ action: 'tampered' }).where(eq(auditEvents.companyId, A)),
      ),
    ).rejects.toThrow();
    await expect(
      db.tx({ companyId: A }, (tx) => tx.delete(auditEvents).where(eq(auditEvents.companyId, A))),
    ).rejects.toThrow();
    // Privileged connection (sees the rows): the trigger still blocks modification.
    await expect(
      pool.query("UPDATE audit_events SET action = 'tampered' WHERE company_id = $1", [A]),
    ).rejects.toThrow(/append-only/);
    await expect(pool.query('DELETE FROM audit_events WHERE company_id = $1', [A])).rejects.toThrow(
      /append-only/,
    );
  });

  it('every table with a company_id column has RLS enabled and forced', async () => {
    const { rows } = await pool.query<{ table: string; enabled: boolean; forced: boolean }>(
      `SELECT c.relname AS table, c.relrowsecurity AS enabled, c.relforcerowsecurity AS forced
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind = 'r'
          AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid
                       AND a.attname = 'company_id' AND NOT a.attisdropped)`,
    );
    expect(rows.length).toBeGreaterThan(15);
    expect(rows.filter((r) => !r.enabled || !r.forced).map((r) => r.table)).toEqual([]);
  });

  it('job queue: tenants see and enqueue only their own jobs; the worker sees all', async () => {
    const job = (companyId: string) => ({
      companyId,
      kind: 'test_job',
      targetId: randomUUID(),
      runAt: new Date(),
    });
    await db.tx({ companyId: A }, (tx) => tx.insert(scheduledJobs).values(job(A)));
    await db.tx({ companyId: B }, (tx) => tx.insert(scheduledJobs).values(job(B)));
    await expect(
      db.tx({ companyId: A }, (tx) => tx.insert(scheduledJobs).values(job(B))),
    ).rejects.toThrow();
    const seenByA = await db.tx({ companyId: A }, (tx) =>
      tx.select().from(scheduledJobs).where(eq(scheduledJobs.kind, 'test_job')),
    );
    expect(seenByA.map((j) => j.companyId)).toEqual([A]);
    const deleted = await db.tx({ companyId: A }, (tx) =>
      tx.delete(scheduledJobs).where(eq(scheduledJobs.companyId, B)).returning(),
    );
    expect(deleted).toEqual([]);
    const worker = await db.tx({}, (tx) =>
      tx.delete(scheduledJobs).where(eq(scheduledJobs.kind, 'test_job')).returning(),
    );
    expect(worker.map((j) => j.companyId).sort()).toEqual([A, B].sort());
  });
});
