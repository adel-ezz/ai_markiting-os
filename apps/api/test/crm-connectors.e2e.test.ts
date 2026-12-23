/**
 * Phase 20 (ADR-0033): CRM connections, scheduled sync against a stubbed CRM API (no network,
 * no real account), the generic signed lead webhook, the appointment funnel and .xlsx import.
 */
import type { INestApplication } from '@nestjs/common';
import type pg from 'pg';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  ConversionAnalysis,
  CrmConnectionView,
  LeadHookCreated,
  LeadImportResult,
  LeadView,
} from '@amos/shared';
import { CrmConnectionsService } from '../src/crm/crm-connections.service.js';
import { hookSignature } from '../src/crm/lead-hooks.service.js';
import type { FetchLike } from '../src/integrations/http/ad-http.js';
import { JobsService } from '../src/jobs/jobs.service.js';
import { makeXlsx } from './fixtures/xlsx.js';
import {
  addMember,
  adminPool,
  createCompany,
  createTestApp,
  errorCode,
  registerUser,
  type TestUser,
} from './helpers.js';

const today = new Date().toISOString().slice(0, 10);
const RANGE = `from=${new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10)}&to=${today}`;

describe('Phase 20: CRM connectors, webhooks and appointment funnel', () => {
  let app: INestApplication;
  let server: App;
  let pool: pg.Pool;
  let svc: CrmConnectionsService;
  let owner: TestUser, marketer: TestUser, analyst: TestUser, outsider: TestUser;
  let A: { id: string }, B: { id: string };
  let hub: CrmConnectionView;
  const base = (c = A) => `/api/v1/companies/${c.id}/crm`;
  const post = (u: TestUser, p: string, body: object = {}) =>
    u.agent.post(p).set('x-csrf-token', u.csrf).send(body);
  const put = (u: TestUser, p: string, body: object = {}) =>
    u.agent.put(p).set('x-csrf-token', u.csrf).send(body);
  const leadsOf = async (u: TestUser, q = '') =>
    ((await u.agent.get(`${base()}/leads${q}`).expect(200)).body as { data: LeadView[] }).data;

  // Stubbed HubSpot: a status flips between syncs to show the funnel moving.
  let stage = 'lead';
  let hubCalls = 0;
  let hubStatus = 200;
  const hubspot: FetchLike = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input.toString());
    if (url.host !== 'api.hubapi.com') return Promise.reject(new Error('unexpected host'));
    hubCalls++;
    expect(init?.method).toBe('POST');
    if (hubStatus !== 200) return Promise.resolve(new Response('{}', { status: hubStatus }));
    return Promise.resolve(
      Response.json({
        results: [
          {
            id: '501',
            createdAt: `${today}T08:00:00Z`,
            properties: {
              firstname: 'Mona',
              lastname: 'S',
              email: 'mona@example.com',
              lifecyclestage: stage,
              lastmodifieddate: `${today}T09:00:00Z`,
              hs_analytics_source_data_2: 'cmp-hub-1',
              source: 'TikTok',
              showed_up: stage === 'customer' ? 'true' : '',
              appt: stage === 'lead' ? '' : today,
            },
          },
          { id: '502', createdAt: `${today}T08:00:00Z`, properties: { email: 'not-an-email' } },
        ],
      }),
    );
  };

  beforeAll(async () => {
    ({ app, server } = await createTestApp());
    pool = adminPool();
    svc = app.get(CrmConnectionsService);
    svc.fetch = hubspot;
    owner = await registerUser(server, 'crmc-owner');
    marketer = await registerUser(server, 'crmc-marketer');
    analyst = await registerUser(server, 'crmc-analyst');
    outsider = await registerUser(server, 'crmc-outsider');
    A = await createCompany(owner, 'CRM Connect Co');
    B = await createCompany(outsider, 'Other CRM Co');
    await addMember(owner, A.id, marketer.email, 'marketer');
    await addMember(owner, A.id, analyst.email, 'analyst');
  });
  afterAll(async () => {
    svc.fetch = undefined;
    await pool.end();
    await app.close();
  });

  it('creates connections with write-only, encrypted credentials for permitted roles', async () => {
    const body = {
      provider: 'hubspot',
      name: 'HubSpot',
      currency: 'AED',
      accessToken: 'pat-na1-super-secret-token',
      mapping: {
        statusMap: {},
        campaignField: 'hs_analytics_source_data_2',
        platformField: 'source',
        bookedField: 'appt',
        attendedField: 'showed_up',
      },
    };
    await post(marketer, `${base()}/connections`, body).expect(403);
    await post(outsider, `${base()}/connections`, body).expect(403);
    expect(
      errorCode(
        await post(owner, `${base()}/connections`, {
          provider: 'salesforce',
          name: 'SF',
          instanceUrl: 'https://evil.example.com',
          clientId: 'abcdef',
          clientSecret: 'abcdef',
        }).expect(400),
      ),
    ).toBe('VALIDATION_FAILED');
    expect(
      (
        await post(owner, `${base()}/connections`, {
          ...body,
          mapping: { statusMap: {}, campaignField: "x' OR 1=1" },
        })
      ).status,
    ).toBe(400);
    const res = await post(owner, `${base()}/connections`, body).expect(201);
    hub = (res.body as { data: CrmConnectionView }).data;
    expect(JSON.stringify(res.body)).not.toContain('super-secret');
    expect(hub).toMatchObject({ provider: 'hubspot', status: 'active', autoSync: true });
    const { rows } = await pool.query<{ cred_ciphertext: Buffer }>(
      'SELECT cred_ciphertext FROM crm_connections WHERE id = $1',
      [hub.id],
    );
    expect(rows[0]?.cred_ciphertext.toString('latin1')).not.toContain('super-secret');
    const list = (await analyst.agent.get(`${base()}/connections`).expect(200)).body as {
      data: CrmConnectionView[];
    };
    expect(list.data.map((c) => c.id)).toEqual([hub.id]);
    expect(JSON.stringify(list)).not.toContain('super-secret');
    // Another company cannot see or touch it.
    await outsider.agent.get(`${base()}/connections`).expect(403);
    await post(outsider, `${base(B)}/connections/${hub.id}/sync`).expect(404);
  });

  it('syncs changed leads, skips invalid records and moves the funnel on later syncs', async () => {
    await post(analyst, `${base()}/connections/${hub.id}/sync`).expect(403);
    const first = await post(marketer, `${base()}/connections/${hub.id}/sync`).expect(200);
    expect((first.body as { data: unknown }).data).toEqual({ created: 1, updated: 0, skipped: 1 });
    let [lead] = (await leadsOf(owner, '?source=crm')).filter(
      (l) => l.externalCampaignId === 'cmp-hub-1',
    );
    expect(lead).toMatchObject({ status: 'new', platform: 'tiktok', currency: 'AED' });
    expect(lead?.bookedAt).toBeNull();

    stage = 'customer';
    await post(owner, `${base()}/connections/${hub.id}/sync`).expect(200, {
      data: { created: 0, updated: 1, skipped: 1 },
    });
    [lead] = (await leadsOf(owner, '?source=crm')).filter(
      (l) => l.externalCampaignId === 'cmp-hub-1',
    );
    expect(lead?.status).toBe('won');
    expect(lead?.bookedAt).not.toBeNull();
    expect(lead?.attendedAt).not.toBeNull();

    const conv = (
      await owner.agent
        .get(`${base()}/crm/conversion?${RANGE}`.replace('/crm/crm', '/crm'))
        .expect(200)
    ).body as ConversionAnalysis;
    expect(conv.totals.counts.booked).toBeGreaterThanOrEqual(1);
    expect(conv.totals.counts.attended).toBeGreaterThanOrEqual(1);
    expect(conv.totals.rates.showRate).toBeCloseTo(
      (100 * conv.totals.counts.attended) / conv.totals.counts.booked,
      1,
    );
    const { rows } = await pool.query<{ action: string }>(
      `SELECT action FROM audit_events WHERE company_id = $1 AND action LIKE 'crm.connection%'`,
      [A.id],
    );
    expect(rows.map((r) => r.action)).toEqual(
      expect.arrayContaining(['crm.connection_create', 'crm.connection_sync']),
    );
  });

  it('records a rejected token as a fatal error and stops scheduled syncs', async () => {
    hubStatus = 401;
    const res = await post(owner, `${base()}/connections/${hub.id}/sync`).expect(502);
    expect(errorCode(res)).toBe('INTEGRATION_FAILED');
    const [c] = (
      (await owner.agent.get(`${base()}/connections`).expect(200)).body as {
        data: CrmConnectionView[];
      }
    ).data;
    expect(c?.status).toBe('error');
    expect(c?.lastError).toContain('Reconnect');
    // A due scheduled job does nothing for a connection in error.
    await pool.query(
      `UPDATE scheduled_jobs SET run_at = now() - interval '1 minute' WHERE target_id = $1`,
      [hub.id],
    );
    const before = hubCalls;
    await app.get(JobsService).runDue();
    expect(hubCalls).toBe(before);
    hubStatus = 200;
  });

  it('lets owners edit the mapping and turn auto-sync off, and delete the connection', async () => {
    await put(marketer, `${base()}/connections/${hub.id}`, { autoSync: false }).expect(403);
    const res = await put(owner, `${base()}/connections/${hub.id}`, {
      autoSync: false,
      mapping: { statusMap: { lead: 'contacted' } },
    }).expect(200);
    expect((res.body as { data: CrmConnectionView }).data).toMatchObject({
      autoSync: false,
      mapping: { statusMap: { lead: 'contacted' } },
    });
    const { rows } = await pool.query('SELECT 1 FROM scheduled_jobs WHERE target_id = $1', [
      hub.id,
    ]);
    expect(rows).toHaveLength(0);
    await owner.agent
      .delete(`${base()}/connections/${hub.id}`)
      .set('x-csrf-token', owner.csrf)
      .expect(204);
    await post(owner, `${base()}/connections/${hub.id}/sync`).expect(404);
  });

  it('accepts signed generic webhook events and rejects unsigned or malformed ones', async () => {
    await post(marketer, `${base()}/hooks`, { name: 'Booking tool' }).expect(403);
    const res = await post(owner, `${base()}/hooks`, {
      name: 'Booking tool',
      currency: 'SAR',
    }).expect(201);
    const created = (res.body as { data: LeadHookCreated }).data;
    expect(created.hook).toMatchObject({ kind: 'generic', status: 'active', mock: false });
    const secret = created.secret ?? '';
    const send = (body: unknown, key = secret) => {
      const raw = JSON.stringify(body);
      const t = String(Math.floor(Date.now() / 1000));
      return request(server)
        .post(new URL(created.url).pathname)
        .set('content-type', 'application/json')
        .set('x-amos-timestamp', t)
        .set('x-amos-signature', hookSignature(key, t, raw))
        .send(raw);
    };
    const ev = {
      externalId: 'bk-1',
      name: 'Huda',
      email: 'huda@example.com',
      platform: 'snapchat',
      campaignId: 'snap-c1',
    };
    await send({ events: [ev] }).expect(200, { data: { accepted: 1 } });
    await send({ events: [{ externalId: 'bk-1', stage: 'booked' }] }).expect(200);
    await send({
      events: [
        { externalId: 'bk-1', stage: 'attended' },
        { externalId: 'bk-1', stage: 'won', value: 900 },
      ],
    }).expect(200);
    const [l] = (await leadsOf(owner)).filter((x) => x.externalCampaignId === 'snap-c1');
    expect(l).toMatchObject({ status: 'won', currency: 'SAR', platform: 'snapchat' });
    expect(l?.attendedAt).not.toBeNull();
    // Wrong key, unknown stage, empty batch: none are imported.
    await send({ events: [{ externalId: 'bk-2' }] }, 'f'.repeat(64)).expect(401);
    expect(
      errorCode(await send({ events: [{ externalId: 'bk-3', stage: 'hired' }] }).expect(400)),
    ).toBe('VALIDATION_FAILED');
    await send({ events: [] }).expect(400);
    const { rows } = await pool.query(
      `SELECT 1 FROM leads WHERE company_id = $1 AND external_id IN ('webhook:bk-2', 'webhook:bk-3')`,
      [A.id],
    );
    expect(rows).toHaveLength(0);
  });

  it('imports an .xlsx workbook with booked/attended columns and reports bad rows', async () => {
    const xlsx = makeXlsx([
      ['name', 'email', 'status', 'platform', 'campaign_id', 'booked', 'attended', 'lead_date'],
      ['Ali', 'ali@example.com', 'qualified', 'meta', 'x-1', 'yes', 'no', 46000],
      ['Bad', 'not-an-email', 'new', 'meta', 'x-1', '', '', ''],
    ]).toString('base64');
    await post(analyst, `${base()}/leads/import-xlsx`, { xlsx }).expect(403);
    const res = await post(marketer, `${base()}/leads/import-xlsx`, { xlsx }).expect(200);
    const r = res.body as LeadImportResult;
    expect(r.created).toBe(1);
    expect(r.errors.map((e) => e.line)).toEqual([3]);
    const [l] = (await leadsOf(owner)).filter((x) => x.externalCampaignId === 'x-1');
    expect(l).toMatchObject({ status: 'qualified', leadDate: '2025-12-09' });
    expect(l?.bookedAt).not.toBeNull();
    expect(l?.attendedAt).toBeNull();
    const bad = await post(marketer, `${base()}/leads/import-xlsx`, {
      xlsx: Buffer.from('a,b\n1,2').toString('base64'),
    }).expect(200);
    expect((bad.body as LeadImportResult).errors[0]?.line).toBe(1);
    await post(marketer, `${base()}/leads/import-xlsx`, { xlsx: '<<not base64>>' }).expect(400);
  });
});
