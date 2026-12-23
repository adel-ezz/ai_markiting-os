import type { INestApplication } from '@nestjs/common';
import type pg from 'pg';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AdConnectionView, LeadHookCreated, LeadHookView, LeadView } from '@amos/shared';
import { hookSignature } from '../src/crm/lead-hooks.service.js';
import {
  addMember,
  adminPool,
  createCompany,
  createTestApp,
  errorCode,
  registerUser,
  type TestUser,
} from './helpers.js';

const path = (url: string) => {
  const u = new URL(url);
  return `${u.pathname}${u.search}`;
};

/** Phase 19 (ADR-0032): Snapchat lead webhooks against a mock connection. */
describe('Phase 19: signed lead webhooks', () => {
  let app: INestApplication;
  let server: App;
  let pool: pg.Pool;
  let owner: TestUser, marketer: TestUser, outsider: TestUser;
  let A: { id: string }, B: { id: string };
  let created: LeadHookCreated;
  const base = (c = A) => `/api/v1/companies/${c.id}`;
  const post = (u: TestUser, p: string, body: object = {}) =>
    u.agent.post(p).set('x-csrf-token', u.csrf).send(body);

  async function connect(u: TestUser, platform: string, company = A) {
    const start = await post(u, `${base(company)}/integrations/${platform}/connect`).expect(200);
    const consent = await u.agent
      .get(path((start.body as { authorizeUrl: string }).authorizeUrl))
      .expect(302);
    await u.agent.get(path(consent.headers.location as string)).expect(302);
    const list = (await u.agent.get(`${base(company)}/integrations/connections`).expect(200))
      .body as { data: AdConnectionView[] };
    const c = list.data.find((x) => x.platform === platform);
    if (!c) throw new Error('no connection');
    return c;
  }

  const deliver = (
    url: string,
    body: object,
    secret: string,
    at = Math.floor(Date.now() / 1000),
  ) => {
    const raw = JSON.stringify(body);
    const t = String(at);
    return request(server)
      .post(path(url))
      .set('content-type', 'application/json')
      .set('t', t)
      .set('signature', hookSignature(secret, t, raw))
      .send(raw);
  };
  const lead = (id: string) => ({
    lead_id: id,
    create_time: String(Date.now()),
    form_id: 'form-1',
    form_name: 'Form',
    ad_account_id: 'acc',
    campaign_id: 'cmp-9',
    campaign_name: 'C',
    ad_id: 'ad-1',
    ad_name: 'A',
    ad_squad_id: 'sq',
    ad_squad_name: 'S',
    first_name: 'Sara',
    last_name: 'Ali',
    email: 'sara@example.com',
    phone_number: '+971500000000',
  });

  beforeAll(async () => {
    ({ app, server } = await createTestApp());
    pool = adminPool();
    owner = await registerUser(server, 'hook-owner');
    marketer = await registerUser(server, 'hook-marketer');
    outsider = await registerUser(server, 'hook-outsider');
    A = await createCompany(owner, 'Hooks Co');
    B = await createCompany(outsider, 'Other Hooks Co');
    await addMember(owner, A.id, marketer.email, 'marketer');
  });
  afterAll(async () => {
    await pool.end();
    await app.close();
  });

  it('creates a Snapchat lead webhook only for Snapchat connections and permitted roles', async () => {
    const meta = await connect(owner, 'meta');
    expect(
      errorCode(
        await post(owner, `${base()}/integrations/connections/${meta.id}/lead-hook`).expect(409),
      ),
    ).toBe('CONFLICT');
    const snap = await connect(owner, 'snapchat');
    await post(marketer, `${base()}/integrations/connections/${snap.id}/lead-hook`).expect(403);
    await post(outsider, `${base()}/integrations/connections/${snap.id}/lead-hook`).expect(403);
    const res = await post(owner, `${base()}/integrations/connections/${snap.id}/lead-hook`).expect(
      201,
    );
    created = (res.body as { data: LeadHookCreated }).data;
    expect(created.hook).toMatchObject({ kind: 'snapchat', mock: true, status: 'active' });
    expect(created.url).toMatch(/\/api\/v1\/hooks\/leads\/[A-Za-z0-9_-]{40,}$/);
    expect(created.secret).toMatch(/^[0-9a-f]{64}$/);
    const { rows } = await pool.query<{ token_hash: string; secret_ciphertext: Buffer }>(
      'SELECT token_hash, secret_ciphertext FROM lead_hooks WHERE id = $1',
      [created.hook.id],
    );
    const token = created.url.split('/').pop() ?? '';
    expect(rows[0]?.token_hash).not.toContain(token);
    expect(rows[0]?.secret_ciphertext.toString('latin1')).not.toContain(created.secret);
  });

  it('imports a signed lead once and attributes it to the campaign', async () => {
    const secret = created.secret ?? '';
    await deliver(created.url, lead('L-1'), secret).expect(200, { data: { accepted: 1 } });
    await deliver(created.url, lead('L-1'), secret).expect(200);
    const leads = (await owner.agent.get(`${base()}/crm/leads`).expect(200)).body as {
      data: LeadView[];
    };
    const mine = leads.data.filter((l) => l.platform === 'snapchat');
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ source: 'ads', externalCampaignId: 'cmp-9', mock: true });
  });

  it('rejects unsigned, forged, stale and unknown deliveries and counts them', async () => {
    const secret = created.secret ?? '';
    await request(server).post(path(created.url)).send(lead('L-2')).expect(401);
    await deliver(created.url, lead('L-2'), 'f'.repeat(64)).expect(401);
    await deliver(created.url, lead('L-2'), secret, Math.floor(Date.now() / 1000) - 3600).expect(
      401,
    );
    await deliver(`${created.url.slice(0, -4)}AAAA`, lead('L-2'), secret).expect(404);
    const hooks = (await owner.agent.get(`${base()}/crm/hooks`).expect(200)).body as {
      data: LeadHookView[];
    };
    expect(hooks.data[0]).toMatchObject({ receivedCount: 2, rejectedCount: 3 });
    const leads = (await owner.agent.get(`${base()}/crm/leads`).expect(200)).body as {
      data: LeadView[];
    };
    expect(leads.data.some((l) => l.platform === 'snapchat' && l.id === 'L-2')).toBe(false);
  });

  it('isolates hooks per company and stops accepting when disabled or deleted', async () => {
    await outsider.agent.get(`${base()}/crm/hooks`).expect(403);
    const other = (await outsider.agent.get(`${base(B)}/crm/hooks`).expect(200)).body as {
      data: LeadHookView[];
    };
    expect(other.data).toEqual([]);
    const id = created.hook.id;
    await marketer.agent
      .put(`${base()}/crm/hooks/${id}/status`)
      .set('x-csrf-token', marketer.csrf)
      .send({ status: 'disabled' })
      .expect(403);
    await owner.agent
      .put(`${base()}/crm/hooks/${id}/status`)
      .set('x-csrf-token', owner.csrf)
      .send({ status: 'disabled' })
      .expect(200);
    await deliver(created.url, lead('L-3'), created.secret ?? '').expect(404);
    await owner.agent
      .delete(`${base()}/crm/hooks/${id}`)
      .set('x-csrf-token', owner.csrf)
      .expect(204);
    const { rows } = await pool.query(
      `SELECT action FROM audit_events WHERE company_id = $1 AND action LIKE 'crm.lead_hook%' ORDER BY created_at`,
      [A.id],
    );
    expect(rows.map((r: { action: string }) => r.action)).toEqual([
      'crm.lead_hook_create',
      'crm.lead_hook_status',
      'crm.lead_hook_delete',
    ]);
  });
});
