import type { INestApplication } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import pg from 'pg';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { NotificationView } from '@amos/shared';
import { Db } from '../src/database/db.service.js';
import { notifications } from '../src/database/schema/index.js';
import {
  addMember,
  createCompany,
  createTestApp,
  errorCode,
  registerUser,
  type TestUser,
} from './helpers.js';

type Inbox = { data: NotificationView[]; unread: number };

describe('Phase 12: in-app notifications', () => {
  let app: INestApplication;
  let server: App;
  let appPool: pg.Pool;
  let owner: TestUser, marketer: TestUser, viewer: TestUser, outsider: TestUser;
  let A: { id: string }, B: { id: string };
  const base = (c = A) => `/api/v1/companies/${c.id}`;
  const inbox = async (u: TestUser, q = '', c = A) =>
    (await u.agent.get(`${base(c)}/notifications${q}`).expect(200)).body as Inbox;
  const post = (u: TestUser, p: string, body: object = {}) =>
    u.agent.post(p).set('x-csrf-token', u.csrf).send(body);

  beforeAll(async () => {
    ({ app, server } = await createTestApp());
    appPool = new pg.Pool({ connectionString: process.env['DATABASE_URL'] });
    owner = await registerUser(server, 'ntf-owner');
    marketer = await registerUser(server, 'ntf-marketer');
    viewer = await registerUser(server, 'ntf-viewer');
    outsider = await registerUser(server, 'ntf-outsider');
    A = await createCompany(owner, 'Notify Co');
    B = await createCompany(outsider, 'Other Notify Co');
    await addMember(owner, A.id, marketer.email, 'marketer');
    await addMember(owner, A.id, viewer.email, 'viewer');
  });
  afterAll(async () => {
    await appPool.end();
    await app.close();
  });

  it('notifies the right members of an emergency stop, privately and per tenant', async () => {
    await post(marketer, `${base()}/spend-controls/emergency-stop`, { reason: 'Test' }).expect(200);
    // Everyone who can read campaigns except the person who pressed the button.
    for (const u of [owner, viewer]) {
      const box = await inbox(u, '?unread=true');
      expect(box.unread).toBe(1);
      expect(box.data[0]).toMatchObject({
        kind: 'emergency_stop',
        link: 'campaigns',
        readAt: null,
      });
      // No personal data in params: the reason is not copied.
      expect(JSON.stringify(box.data[0]?.params)).not.toContain('Test');
    }
    expect((await inbox(marketer)).data).toHaveLength(0);
    expect((await inbox(outsider, '', B)).data).toHaveLength(0);
    expect(errorCode(await outsider.agent.get(`${base()}/notifications`))).toBe(
      'TENANT_ACCESS_DENIED',
    );
  });

  it('lets a user mark only their own notifications as read', async () => {
    const ownerN = (await inbox(owner)).data[0];
    const viewerN = (await inbox(viewer)).data[0];
    if (!ownerN || !viewerN) throw new Error('seed missing');
    // Another member's notification is invisible: 404, and it stays unread.
    expect(
      errorCode(await post(marketer, `${base()}/notifications/${viewerN.id}/read`).expect(404)),
    ).toBe('NOT_FOUND');
    expect((await inbox(viewer)).unread).toBe(1);
    await post(viewer, `${base()}/notifications/${viewerN.id}/read`).expect(204);
    await post(viewer, `${base()}/notifications/${viewerN.id}/read`).expect(204); // idempotent
    expect((await inbox(viewer)).unread).toBe(0);
    expect((await inbox(owner)).unread).toBe(1);
    await post(owner, `${base()}/notifications/read-all`).expect(204);
    expect((await inbox(owner, '?unread=true')).data).toHaveLength(0);
    // State-changing requests still require the CSRF token.
    await owner.agent.post(`${base()}/notifications/read-all`).expect(403);
  });

  it('enforces recipient privacy in PostgreSQL itself (RLS)', async () => {
    const db = new Db(appPool);
    const ownerId = (await owner.agent.get('/api/v1/auth/session').expect(200)).body as {
      user: { id: string };
    };
    // Same company, a different user: zero rows even without an application-level user filter.
    const asOther = await db.tx(
      { companyId: A.id, userId: '00000000-0000-4000-8000-000000000000' },
      (tx) => tx.select().from(notifications).where(eq(notifications.companyId, A.id)),
    );
    expect(asOther).toHaveLength(0);
    const asOwner = await db.tx({ companyId: A.id, userId: ownerId.user.id }, (tx) =>
      tx.select().from(notifications),
    );
    expect(asOwner.length).toBeGreaterThan(0);
    expect(asOwner.every((n) => n.userId === ownerId.user.id)).toBe(true);
    // Wrong company context: nothing, even for the right user.
    const wrongTenant = await db.tx({ companyId: B.id, userId: ownerId.user.id }, (tx) =>
      tx
        .select()
        .from(notifications)
        .where(and(eq(notifications.userId, ownerId.user.id))),
    );
    expect(wrongTenant).toHaveLength(0);
  });
});
