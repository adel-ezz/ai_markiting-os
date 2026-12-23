import type { INestApplication } from '@nestjs/common';
import pg from 'pg';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AuthService } from '../src/auth/auth.service.js';
import {
  addMember,
  adminPool,
  createCompany,
  createTestApp,
  errorCode,
  loginUser,
  PASSWORD,
  registerUser,
  uniqueEmail,
  type TestUser,
} from './helpers.js';

describe('Companies, membership, RBAC and tenant isolation (HTTP)', () => {
  let app: INestApplication;
  let server: App;
  let pool: pg.Pool;
  let owner: TestUser;
  let outsider: TestUser;
  let company: { id: string; slug: string };

  beforeAll(async () => {
    ({ app, server } = await createTestApp());
    pool = adminPool();
    owner = await registerUser(server, 'owner');
    outsider = await registerUser(server, 'outsider');
    company = await createCompany(owner, 'Alpha');
  });
  afterAll(async () => {
    await app.close();
    await pool.end();
  });

  const url = (path = '') => `/api/v1/companies/${company.id}${path}`;

  it('creator becomes owner; listing shows only own companies', async () => {
    const res = await owner.agent.get(url()).expect(200);
    expect((res.body as { myRole: string }).myRole).toBe('company_owner');
    await createCompany(outsider, 'Beta');
    const list = (await owner.agent.get('/api/v1/companies').expect(200)).body as {
      data: { id: string }[];
    };
    expect(list.data.map((c) => c.id)).toEqual([company.id]);
  });

  it('rejects duplicate slugs and invalid input', async () => {
    const dup = await owner.agent
      .post('/api/v1/companies')
      .set('x-csrf-token', owner.csrf)
      .send({ name: 'Dup', slug: company.slug });
    expect(errorCode(dup)).toBe('CONFLICT');
    const bad = await owner.agent
      .post('/api/v1/companies')
      .set('x-csrf-token', owner.csrf)
      .send({ name: 'Bad', slug: 'Bad Slug!' });
    expect(errorCode(bad)).toBe('VALIDATION_FAILED');
  });

  it('denies non-members every tenant route', async () => {
    const h = { 'x-csrf-token': outsider.csrf };
    for (const res of [
      await outsider.agent.get(url()),
      await outsider.agent.get(url('/members')),
      await outsider.agent.get(url('/audit-events')),
      await outsider.agent.get(url('/secrets')),
      await outsider.agent.patch(url()).set(h).send({ name: 'Hacked' }),
      await outsider.agent
        .post(url('/members'))
        .set(h)
        .send({ email: outsider.email, role: 'company_owner' }),
    ]) {
      expect(res.status).toBe(403);
      expect(errorCode(res)).toBe('TENANT_ACCESS_DENIED');
    }
    await outsider.agent.get('/api/v1/companies/not-a-uuid').expect(400);
  });

  it('enforces the RBAC matrix for viewers', async () => {
    const viewer = await registerUser(server, 'viewer');
    await addMember(owner, company.id, viewer.email, 'viewer');
    await viewer.agent.get(url()).expect(200);
    expect(
      errorCode(
        await viewer.agent.patch(url()).set('x-csrf-token', viewer.csrf).send({ name: 'X' }),
      ),
    ).toBe('FORBIDDEN');
    expect(errorCode(await viewer.agent.get(url('/members')))).toBe('FORBIDDEN');
    expect(errorCode(await viewer.agent.get(url('/secrets')))).toBe('FORBIDDEN');
    expect(errorCode(await viewer.agent.get(url('/audit-events')))).toBe('FORBIDDEN');
    const other = await registerUser(server, 'victim');
    await addMember(owner, company.id, other.email, 'viewer');
    expect(
      errorCode(
        await viewer.agent.delete(url(`/members/${other.id}`)).set('x-csrf-token', viewer.csrf),
      ),
    ).toBe('FORBIDDEN');
    // Any member may leave.
    await viewer.agent
      .delete(url(`/members/${viewer.id}`))
      .set('x-csrf-token', viewer.csrf)
      .expect(204);
    await viewer.agent.get(url()).expect(403);
  });

  it('prevents privilege escalation by managers', async () => {
    const manager = await registerUser(server, 'manager');
    await addMember(owner, company.id, manager.email, 'marketing_manager');
    const h = { 'x-csrf-token': manager.csrf };
    const target = await registerUser(server, 'target');
    expect(
      errorCode(
        await manager.agent
          .post(url('/members'))
          .set(h)
          .send({ email: target.email, role: 'company_owner' }),
      ),
    ).toBe('ROLE_ESCALATION_DENIED');
    await manager.agent
      .post(url('/members'))
      .set(h)
      .send({ email: target.email, role: 'marketer' })
      .expect(201);
    expect(
      errorCode(
        await manager.agent
          .patch(url(`/members/${owner.id}`))
          .set(h)
          .send({ role: 'viewer' }),
      ),
    ).toBe('ROLE_ESCALATION_DENIED');
    expect(
      errorCode(
        await manager.agent
          .patch(url(`/members/${manager.id}`))
          .set(h)
          .send({ role: 'company_owner' }),
      ),
    ).toBe('ROLE_ESCALATION_DENIED');
    expect(errorCode(await manager.agent.delete(url(`/members/${owner.id}`)).set(h))).toBe(
      'ROLE_ESCALATION_DENIED',
    );
  });

  it('always keeps at least one owner', async () => {
    const h = { 'x-csrf-token': owner.csrf };
    expect(
      errorCode(
        await owner.agent
          .patch(url(`/members/${owner.id}`))
          .set(h)
          .send({ role: 'viewer' }),
      ),
    ).toBe('LAST_OWNER_REQUIRED');
    expect(errorCode(await owner.agent.delete(url(`/members/${owner.id}`)).set(h))).toBe(
      'LAST_OWNER_REQUIRED',
    );
  });

  it('gives platform admins read-only access', async () => {
    const email = uniqueEmail('admin');
    await app
      .get(AuthService)
      .createUser({ email, password: PASSWORD, displayName: 'Admin', locale: 'en' }, true, {
        requestId: 't',
        ip: null,
        userAgent: null,
      });
    const admin = await loginUser(server, email);
    await admin.agent.get(url()).expect(200);
    await admin.agent.get(url('/audit-events')).expect(200);
    expect(
      errorCode(await admin.agent.patch(url()).set('x-csrf-token', admin.csrf).send({ name: 'X' })),
    ).toBe('FORBIDDEN');
    expect(errorCode(await admin.agent.get(url('/secrets')))).toBe('FORBIDDEN');
    // Every cross-tenant read is audited in the tenant's own trail, visible to the owner.
    const trail = (await owner.agent.get(url('/audit-events?limit=100')).expect(200)).body as {
      data: { action: string; actorUserId: string; metadata: { permission?: string } }[];
    };
    const access = trail.data.filter(
      (e) => e.action === 'platform_admin.access' && e.actorUserId === admin.id,
    );
    expect(access.length).toBeGreaterThanOrEqual(2);
    expect(access.map((e) => e.metadata.permission)).toEqual(
      expect.arrayContaining(['company:read', 'audit:read']),
    );
  });

  it('records an audit trail readable only within the company', async () => {
    await owner.agent
      .patch(url())
      .set('x-csrf-token', owner.csrf)
      .send({ name: 'Alpha Renamed' })
      .expect(200);
    const res = await owner.agent.get(url('/audit-events?limit=100')).expect(200);
    const actions = (res.body as { data: { action: string; companyId: string }[] }).data.map(
      (e) => e.action,
    );
    expect(actions).toEqual(
      expect.arrayContaining(['company.create', 'member.add', 'company.update', 'member.remove']),
    );
    const page = (await owner.agent.get(url('/audit-events?limit=1')).expect(200)).body as {
      data: unknown[];
      nextCursor: string;
    };
    expect(page.data).toHaveLength(1);
    expect(page.nextCursor).toBeTruthy();
  });

  it('deletes a company only with confirmation, cascading tenant data and keeping an audit record', async () => {
    const temp = await createCompany(owner, 'Temp');
    const h = { 'x-csrf-token': owner.csrf };
    expect(
      errorCode(
        await owner.agent
          .delete(`/api/v1/companies/${temp.id}`)
          .set(h)
          .send({ confirmSlug: 'wrong-slug' }),
      ),
    ).toBe('VALIDATION_FAILED');
    await owner.agent
      .delete(`/api/v1/companies/${temp.id}`)
      .set(h)
      .send({ confirmSlug: temp.slug })
      .expect(204);
    await owner.agent.get(`/api/v1/companies/${temp.id}`).expect(403);
    const m = await pool.query('SELECT 1 FROM memberships WHERE company_id = $1', [temp.id]);
    expect(m.rowCount).toBe(0);
    const a = await pool.query(
      "SELECT 1 FROM audit_events WHERE action = 'company.delete' AND target_id = $1 AND company_id IS NULL",
      [temp.id],
    );
    expect(a.rowCount).toBe(1);
    // The deleted company's own trail is retained (append-only) but unreachable through the API.
    const kept = await pool.query('SELECT 1 FROM audit_events WHERE company_id = $1', [temp.id]);
    expect(kept.rowCount).toBeGreaterThan(0);
    await expect(
      pool.query('DELETE FROM audit_events WHERE company_id = $1', [temp.id]),
    ).rejects.toThrow(/append-only/);
    // Re-using the slug creates a new tenant id that cannot see the old trail.
    const reborn = await owner.agent
      .post('/api/v1/companies')
      .set(h)
      .send({ name: 'Temp again', slug: temp.slug })
      .expect(201);
    const rebornId = (reborn.body as { id: string }).id;
    expect(rebornId).not.toBe(temp.id);
    const trail = (
      await owner.agent.get(`/api/v1/companies/${rebornId}/audit-events?limit=100`).expect(200)
    ).body as { data: { action: string }[] };
    expect(trail.data.map((e) => e.action)).toEqual(['company.create']);
  });
});
