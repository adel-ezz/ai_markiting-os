import type { INestApplication } from '@nestjs/common';
import type pg from 'pg';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  AdConnectionView,
  AnalyticsOverview,
  ConversionAnalysis,
  LeadImportResult,
  LeadView,
} from '@amos/shared';
import { CrmService } from '../src/crm/crm.service.js';
import { JobsService } from '../src/jobs/jobs.service.js';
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
const iso = (d: Date) => d.toISOString().slice(0, 10);
const daysAgo = (n: number) => iso(new Date(Date.now() - n * 86_400_000));
const RANGE = `from=${daysAgo(30)}&to=${daysAgo(0)}`;

describe('Phase 10: CRM, lead quality and sales', () => {
  let app: INestApplication;
  let server: App;
  let pool: pg.Pool;
  let owner: TestUser, analyst: TestUser, creative: TestUser, outsider: TestUser;
  let A: { id: string }, B: { id: string };
  const base = (c = A) => `/api/v1/companies/${c.id}`;
  const send = (
    u: TestUser,
    m: 'post' | 'patch' | 'put' | 'delete',
    p: string,
    body: object = {},
  ) => u.agent[m](p).set('x-csrf-token', u.csrf).send(body);
  const leadsOf = async (u: TestUser, q = '') =>
    ((await u.agent.get(`${base()}/crm/leads${q}`).expect(200)).body as { data: LeadView[] }).data;

  beforeAll(async () => {
    ({ app, server } = await createTestApp());
    pool = adminPool();
    owner = await registerUser(server, 'crm-owner');
    analyst = await registerUser(server, 'crm-analyst');
    creative = await registerUser(server, 'crm-creative');
    outsider = await registerUser(server, 'crm-outsider');
    A = await createCompany(owner, 'Leads Co');
    B = await createCompany(outsider, 'Other Leads Co');
    await addMember(owner, A.id, analyst.email, 'analyst');
    await addMember(owner, A.id, creative.email, 'creative');
  });
  afterAll(async () => {
    await pool.end();
    await app.close();
  });

  it('enforces permissions, masks contacts for read-only roles and isolates tenants', async () => {
    const created = (
      await send(owner, 'post', `${base()}/crm/leads`, {
        contact: {
          name: 'Ada Lovelace',
          email: 'ada@analytical.example.com',
          phone: '+44 20 7946 0000',
          company: 'Engines Ltd',
        },
        status: 'contacted',
      }).expect(201)
    ).body as LeadView;
    expect(created.contact?.email).toBe('ada@analytical.example.com');
    expect(created.scoreReasons.map((r) => r.code)).toEqual(
      expect.arrayContaining(['business_email', 'phone', 'company', 'status_contacted']),
    );
    const masked = (await leadsOf(analyst)).find((l) => l.id === created.id);
    expect(masked?.masked).toBe(true);
    expect(masked?.contact?.email).toBe('a***@analytical.example.com');
    expect(masked?.contact?.phone).toBe('***00');
    expect(errorCode(await send(analyst, 'post', `${base()}/crm/leads`, { contact: {} }))).toBe(
      'FORBIDDEN',
    );
    expect((await creative.agent.get(`${base()}/crm/leads`)).status).toBe(403);
    expect((await outsider.agent.get(`${base()}/crm/leads`)).status).toBe(403);
    expect(
      (
        await send(outsider, 'patch', `${base(B)}/crm/leads/${created.id}`, {
          version: 1,
          status: 'won',
        })
      ).status,
    ).toBe(404);
    expect(
      errorCode(await send(owner, 'post', `${base()}/crm/leads`, { contact: { email: 'nope' } })),
    ).toBe('VALIDATION_FAILED');
  });

  it('stores contact details encrypted, never in audit metadata', async () => {
    const { rows } = await pool.query<{ ct: Buffer; notes: string }>(
      `SELECT pii_ciphertext AS ct, notes FROM leads WHERE company_id = $1`,
      [A.id],
    );
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) expect(r.ct.toString('latin1')).not.toContain('ada@');
    const audit = await pool.query<{ m: string }>(
      `SELECT metadata::text AS m FROM audit_events WHERE company_id = $1 AND action LIKE 'lead.%'`,
      [A.id],
    );
    expect(audit.rows.length).toBeGreaterThan(0);
    for (const a of audit.rows) expect(a.m).not.toMatch(/ada|Lovelace|7946/);
  });

  it('updates status with optimistic locking; concurrent edits conflict instead of overwriting', async () => {
    const [lead] = await leadsOf(owner);
    if (!lead) throw new Error('no lead');
    const results = await Promise.all(
      ['qualified', 'lost'].map((status) =>
        send(owner, 'patch', `${base()}/crm/leads/${lead.id}`, { version: lead.version, status }),
      ),
    );
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    const won = (
      await send(owner, 'patch', `${base()}/crm/leads/${lead.id}`, {
        version: lead.version + 1,
        status: 'won',
        value: 1500,
      }).expect(200)
    ).body as LeadView;
    expect(won.wonAt).not.toBeNull();
    expect(won.valueMicros).toBe(1_500_000_000);
    expect(won.qualifiedAt).not.toBeNull(); // won implies it reached qualified
  });

  it('imports CSV with per-line errors and updates rows that carry an external id', async () => {
    const csv = [
      'external_id,name,email,status,value,platform,campaign_id,lead_date',
      `x1,Grace,grace@navy.example.com,new,,meta,c-1,${daysAgo(3)}`,
      `x2,"Hopper, G",bad-email,new,,meta,c-1,${daysAgo(3)}`,
      `x3,=cmd(),,qualified,10,meta,c-1,${daysAgo(2)}`,
      `x4,Kay,,teleported,,,,`,
    ].join('\r\n');
    const r = (await send(owner, 'post', `${base()}/crm/leads/import`, { csv }).expect(200))
      .body as LeadImportResult;
    expect(r.created).toBe(2);
    expect(r.errors.map((e) => e.line)).toEqual([3, 5]);
    const again = (
      await send(owner, 'post', `${base()}/crm/leads/import`, {
        csv: `external_id,status\nx1,won\nx3,qualified`,
      }).expect(200)
    ).body as LeadImportResult;
    expect(again).toMatchObject({ created: 0, updated: 1 });
    // A file without a status column must not reset statuses.
    await send(owner, 'post', `${base()}/crm/leads/import`, {
      csv: `external_id,value\nx3,10`,
    }).expect(200);
    const x3 = (await leadsOf(owner, '?source=import')).find((l) => l.status === 'qualified');
    expect(x3?.valueMicros).toBe(10_000_000);
    const bad = (
      await send(owner, 'post', `${base()}/crm/leads/import`, { csv: 'secret_col\n1' }).expect(200)
    ).body as LeadImportResult;
    expect(bad.errors[0]?.message).toMatch(/Unknown columns/);
    expect(errorCode(await send(analyst, 'post', `${base()}/crm/leads/import`, { csv }))).toBe(
      'FORBIDDEN',
    );
  });

  it('syncs mock CRM leads, attributes them to campaigns and feeds lead quality KPIs', async () => {
    const start = await send(owner, 'post', `${base()}/integrations/meta/connect`).expect(200);
    const consent = await owner.agent
      .get(path((start.body as { authorizeUrl: string }).authorizeUrl))
      .expect(302);
    await owner.agent.get(path(consent.headers.location as string)).expect(302);
    const conn = (
      (await owner.agent.get(`${base()}/integrations/connections`).expect(200)).body as {
        data: AdConnectionView[];
      }
    ).data[0];
    await send(owner, 'post', `${base()}/integrations/connections/${conn?.id ?? ''}/sync`, {
      from: daysAgo(30),
      to: daysAgo(1),
    }).expect(200);
    const s1 = (await send(owner, 'post', `${base()}/crm/sync`).expect(200)).body as {
      created: number;
      mock: boolean;
    };
    expect(s1.mock).toBe(true);
    expect(s1.created).toBeGreaterThan(0);
    const s2 = (await send(owner, 'post', `${base()}/crm/sync`).expect(200)).body as {
      created: number;
      updated: number;
    };
    expect(s2).toMatchObject({ created: 0, updated: 0 }); // idempotent
    // Mock statuses derive from the (random) campaign UUIDs, so a run may sync no won lead.
    // Close one attributed synced lead through the API so attribution is always exercised.
    const synced = (await leadsOf(owner, '?source=crm')).find(
      (l) => l.externalCampaignId !== null && l.status !== 'won',
    );
    expect(synced).toBeDefined();
    await send(owner, 'patch', `${base()}/crm/leads/${synced?.id ?? ''}`, {
      version: synced?.version,
      status: 'won',
    }).expect(200);

    const conv = (await owner.agent.get(`${base()}/crm/conversion?${RANGE}`).expect(200))
      .body as ConversionAnalysis;
    expect(conv.mock).toBe(true);
    const { rows } = await pool.query<{ n: string; q: string; w: string }>(
      `SELECT count(*) n, count(qualified_at) q, count(*) FILTER (WHERE status='won') w
         FROM leads WHERE company_id=$1 AND lead_date BETWEEN $2 AND $3`,
      [A.id, daysAgo(30), daysAgo(0)],
    );
    expect(conv.totals.counts.leads).toBe(Number(rows[0]?.n));
    expect(conv.totals.counts.qualified).toBe(Number(rows[0]?.q));
    expect(conv.totals.counts.won).toBe(Number(rows[0]?.w));
    const attributed = conv.byCampaign.filter((c) => c.spendMicros > 0 && c.counts.won > 0);
    expect(attributed.length).toBeGreaterThan(0);
    const c0 = attributed[0];
    expect(c0?.rates.cacMicros).toBe(Math.round((c0?.spendMicros ?? 0) / (c0?.counts.won ?? 1)));

    const ov = (await owner.agent.get(`${base()}/analytics/overview?${RANGE}`).expect(200))
      .body as AnalyticsOverview;
    const lg = ov.campaigns.find((c) => c.objective === 'lead_generation');
    const lqr = [...(lg?.scorecard.primary ?? []), ...(lg?.scorecard.secondary ?? [])].find(
      (k) => k.id === 'lead_quality_rate',
    );
    expect(lqr?.value).not.toBeNull();
    expect((await analyst.agent.get(`${base()}/crm/conversion?${RANGE}`)).status).toBe(200);
  });

  it('erases contact details on request (right to erasure) without losing the metric', async () => {
    const [lead] = await leadsOf(owner, '?source=manual');
    if (!lead) throw new Error('no lead');
    await send(owner, 'post', `${base()}/crm/leads/${lead.id}/erase`).expect(204);
    const after = (await leadsOf(owner)).find((l) => l.id === lead.id);
    expect(after).toMatchObject({ anonymized: true, contact: null, status: lead.status });
    const { rows } = await pool.query<{ ct: Buffer | null }>(
      'SELECT pii_ciphertext AS ct FROM leads WHERE id=$1',
      [lead.id],
    );
    expect(rows[0]?.ct).toBeNull();
  });

  it('retention job anonymises contacts older than the configured window', async () => {
    const old = (
      await send(owner, 'post', `${base()}/crm/leads`, {
        contact: { email: 'old@example.com' },
        leadDate: daysAgo(90),
      }).expect(201)
    ).body as LeadView;
    const recent = (
      await send(owner, 'post', `${base()}/crm/leads`, {
        contact: { email: 'new@example.com' },
        leadDate: daysAgo(5),
      }).expect(201)
    ).body as LeadView;
    expect(
      errorCode(
        await send(owner, 'put', `${base()}/crm/settings`, { piiRetentionDays: 5, version: 0 }),
      ),
    ).toBe('VALIDATION_FAILED');
    await send(owner, 'put', `${base()}/crm/settings`, { piiRetentionDays: 30, version: 0 }).expect(
      200,
    );
    expect(
      errorCode(
        await send(owner, 'put', `${base()}/crm/settings`, { piiRetentionDays: 60, version: 0 }),
      ),
    ).toBe('VERSION_CONFLICT');
    await pool.query(
      `UPDATE scheduled_jobs SET run_at = now() - interval '1 second' WHERE kind='lead_retention' AND target_id=$1`,
      [A.id],
    );
    await app.get(JobsService).runDue();
    const list = await leadsOf(owner);
    expect(list.find((l) => l.id === old.id)?.anonymized).toBe(true);
    expect(list.find((l) => l.id === recent.id)?.contact?.email).toBe('new@example.com');
    const settings = (await owner.agent.get(`${base()}/crm/settings`).expect(200)).body as {
      lastPurgeAt: string | null;
    };
    expect(settings.lastPurgeAt).not.toBeNull();
    const { rows } = await pool.query<{ n: string }>(
      `SELECT count(*) n FROM scheduled_jobs WHERE kind='lead_retention' AND target_id=$1 AND run_at > now()`,
      [A.id],
    );
    expect(Number(rows[0]?.n)).toBe(1); // rescheduled
    // Other tenants are untouched by A's purge.
    expect(
      await app
        .get(CrmService)
        .campaignCounts(
          { companyId: B.id, userId: outsider.id },
          { from: daysAgo(400), to: daysAgo(0) },
        ),
    ).toBeNull();
  });
});
