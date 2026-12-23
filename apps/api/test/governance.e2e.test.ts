import type { INestApplication } from '@nestjs/common';
import type pg from 'pg';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AuditEventView, RetentionView, SecurityAlert } from '@amos/shared';
import { RetentionService } from '../src/governance/retention.service.js';
import {
  addMember,
  adminPool,
  createCompany,
  createTestApp,
  errorCode,
  loginUser,
  registerUser,
  type TestUser,
} from './helpers.js';

describe('Phase 13: audit visibility and data retention (PP-06, PP-07, PP-08)', () => {
  let app: INestApplication;
  let server: App;
  let pool: pg.Pool;
  let owner: TestUser, analyst: TestUser, viewer: TestUser, admin: TestUser, outsider: TestUser;
  let A: { id: string };
  const put = (u: TestUser, p: string, body: object) =>
    u.agent.put(p).set('x-csrf-token', u.csrf).send(body);

  beforeAll(async () => {
    ({ app, server } = await createTestApp());
    pool = adminPool();
    owner = await registerUser(server, 'gov-owner');
    analyst = await registerUser(server, 'gov-analyst');
    outsider = await registerUser(server, 'gov-outsider');
    viewer = await registerUser(server, 'gov-viewer');
    const adminUser = await registerUser(server, 'gov-admin');
    await pool.query('UPDATE users SET is_platform_admin = true WHERE id = $1', [adminUser.id]);
    admin = await loginUser(server, adminUser.email);
    A = await createCompany(owner, 'Governed Co');
    await addMember(owner, A.id, analyst.email, 'analyst');
    await addMember(owner, A.id, viewer.email, 'viewer');
  });
  afterAll(async () => {
    await pool.end();
    await app.close();
  });

  it('exports the tenant audit trail as safe CSV, only for audit:read in that company', async () => {
    const day = new Date().toISOString().slice(0, 10);
    const url = `/api/v1/companies/${A.id}/audit-events/export.csv?from=${day}&to=${day}`;
    const res = await owner.agent.get(url).expect(200);
    expect(res.headers['content-type']).toContain('text/csv');
    const text = res.text;
    expect(text.split('\r\n')[0]).toBe(
      'id,time,action,outcome,actor,target_type,target_id,ip,details',
    );
    expect(text).toContain('member.add');
    expect(errorCode(await viewer.agent.get(url))).toBe('FORBIDDEN');
    expect(errorCode(await outsider.agent.get(url))).toBe('TENANT_ACCESS_DENIED');
  });

  it('shows platform audit and security alerts to platform admins only; admins can unlock', async () => {
    // A lockout produces an alert.
    const victim = await registerUser(server, 'gov-victim');
    for (let i = 0; i < 4; i++)
      await request(server)
        .post('/api/v1/auth/login')
        .send({ email: victim.email, password: 'Wrong-Password-123' });
    // Cross-tenant read by the admin is visible at platform level.
    await admin.agent.get(`/api/v1/companies/${A.id}`).expect(200);

    expect(errorCode(await owner.agent.get('/api/v1/admin/audit'))).toBe('FORBIDDEN');
    const audit = (await admin.agent.get('/api/v1/admin/audit?limit=100').expect(200)).body as {
      data: AuditEventView[];
    };
    expect(audit.data.every((e) => e.companyId === null)).toBe(true);
    expect(audit.data.some((e) => e.action === 'auth.login')).toBe(true);
    expect(
      audit.data.some((e) => e.action === 'platform_admin.access' && e.targetId === A.id),
    ).toBe(true);
    // Tenant events never leak into the platform view.
    expect(audit.data.some((e) => e.action === 'member.add')).toBe(false);

    const alerts = (await admin.agent.get('/api/v1/admin/security-alerts').expect(200)).body as {
      data: SecurityAlert[];
    };
    expect(alerts.data).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'account_locked', subject: victim.id }),
        expect.objectContaining({ kind: 'admin_cross_tenant_access', subject: A.id }),
      ]),
    );

    expect(
      errorCode(
        await owner.agent
          .post('/api/v1/admin/users/unlock')
          .set('x-csrf-token', owner.csrf)
          .send({ email: victim.email }),
      ),
    ).toBe('FORBIDDEN');
    await admin.agent
      .post('/api/v1/admin/users/unlock')
      .set('x-csrf-token', admin.csrf)
      .send({ email: victim.email })
      .expect(204);
    await loginUser(server, victim.email);
  });

  it('validates retention windows, uses optimistic concurrency and purges with the maintenance role', async () => {
    const base = `/api/v1/companies/${A.id}/retention`;
    const current = (await owner.agent.get(base).expect(200)).body as RetentionView;
    expect(current).toMatchObject({ auditDays: 730, version: 0 });
    const settings = {
      auditDays: 365,
      aiUsageDays: 400,
      conversationDays: 30,
      notificationDays: 7,
      knowledgeDays: null,
    };
    expect(errorCode(await put(owner, base, { ...settings, auditDays: 30, version: 0 }))).toBe(
      'VALIDATION_FAILED',
    );
    expect(errorCode(await put(analyst, base, { ...settings, version: 0 }))).toBe('FORBIDDEN');
    await put(owner, base, { ...settings, version: 0 }).expect(200);
    expect(errorCode(await put(owner, base, { ...settings, version: 0 }))).toBe('VERSION_CONFLICT');

    // Seed old and recent rows (privileged connection, as if time had passed).
    await pool.query(
      "INSERT INTO notifications (company_id, user_id, kind, link, created_at) VALUES ($1, $2, 'report_ready', 'reports', now() - interval '10 days'), ($1, $2, 'report_ready', 'reports', now())",
      [A.id, owner.id],
    );
    await pool.query(
      "INSERT INTO audit_events (company_id, action, created_at) VALUES ($1, 'test.old', now() - interval '400 days'), ($1, 'test.recent', now() - interval '300 days')",
      [A.id],
    );
    // The API role itself still cannot delete audit records.
    const appPool = new (await import('pg')).default.Pool({
      connectionString: process.env['DATABASE_URL'],
    });
    const c = await appPool.connect();
    try {
      await c.query('BEGIN');
      await c.query('SET LOCAL ROLE amos_app');
      await c.query(`SELECT set_config('app.company_id', $1, true)`, [A.id]);
      await expect(c.query("DELETE FROM audit_events WHERE action = 'test.old'")).rejects.toThrow();
      await c.query('ROLLBACK');
    } finally {
      c.release();
      await appPool.end();
    }

    const result = await app.get(RetentionService).purge();
    expect(result.deleted['audit_events']).toBeGreaterThanOrEqual(1);
    expect(result.deleted['notifications']).toBeGreaterThanOrEqual(1);
    const left = await pool.query<{ action: string }>(
      "SELECT action FROM audit_events WHERE company_id = $1 AND action LIKE 'test.%'",
      [A.id],
    );
    expect(left.rows.map((r) => r.action)).toEqual(['test.recent']);
    const notes = await pool.query<{ n: string }>(
      'SELECT count(*) AS n FROM notifications WHERE company_id = $1',
      [A.id],
    );
    expect(Number(notes.rows[0]?.n)).toBe(1);
    expect(((await owner.agent.get(base)).body as RetentionView).lastPurgeAt).not.toBeNull();
    // Idempotent.
    const again = await app.get(RetentionService).purge();
    expect(again.deleted['audit_events'] ?? 0).toBe(0);
  });

  it('removes a deleted company audit trail one year after deletion, not before', async () => {
    const gone = await createCompany(owner, 'Gone Co');
    await owner.agent
      .delete(`/api/v1/companies/${gone.id}`)
      .set('x-csrf-token', owner.csrf)
      .send({ confirmSlug: gone.slug })
      .expect(204);
    await app.get(RetentionService).purge();
    const kept = await pool.query('SELECT 1 FROM audit_events WHERE company_id = $1', [gone.id]);
    expect(kept.rowCount).toBeGreaterThan(0);
    await pool
      .query(
        "UPDATE audit_events SET created_at = now() - interval '366 days' WHERE action = 'company.delete' AND target_id = $1",
        [gone.id],
      )
      .catch(async () => {
        // audit_events is append-only even for the test owner: re-insert an old deletion record instead.
        await pool.query(
          "INSERT INTO audit_events (action, target_type, target_id, created_at) VALUES ('company.delete', 'company', $1, now() - interval '366 days')",
          [gone.id],
        );
      });
    await app.get(RetentionService).purge();
    const after = await pool.query('SELECT 1 FROM audit_events WHERE company_id = $1', [gone.id]);
    expect(after.rowCount).toBe(0);
  });
});
