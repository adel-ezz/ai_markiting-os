/**
 * Phase 23 system validation: the complete marketing lifecycle for seven industries, each in
 * its own company, run concurrently against the real API and PostgreSQL:
 *
 *   onboarding → market research → strategy → content → campaign planning → campaign creation
 *   (approval-gated launch) → performance sync → CRM leads and attribution → analytics report →
 *   optimisation → intelligence → daily operations plan
 *
 * Every external system is the labelled mock adapter with synthetic data; nothing reaches a real
 * platform. Afterwards, every company's data must be invisible to every other company.
 */
import type { INestApplication } from '@nestjs/common';
import type pg from 'pg';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  ActionPlanView,
  AdConnectionView,
  AdInsightRow,
  CampaignView,
  IntelReportView,
  LeadImportResult,
  Objective,
  ResourceRecord,
} from '@amos/shared';
import { ProviderRegistry } from '../src/ai/providers/provider-registry.js';
import type { MockLlmProvider } from '../src/ai/providers/mock-llm.provider.js';
import { createCompany, adminPool, createTestApp, registerUser, type TestUser } from './helpers.js';

const DAY = 86_400_000;
const iso = (d: Date) => d.toISOString().slice(0, 10);

interface Industry {
  key: string;
  industry: string;
  platform: 'meta' | 'tiktok' | 'snapchat' | 'google';
  objective: Objective;
  research: string;
}
const INDUSTRIES: Industry[] = [
  {
    key: 'clinic',
    industry: 'Healthcare and aesthetic clinics',
    platform: 'meta',
    objective: 'lead_generation',
    research: 'aesthetic clinics',
  },
  {
    key: 'shop',
    industry: 'E-commerce',
    platform: 'google',
    objective: 'sales',
    research: 'online fashion',
  },
  {
    key: 'estate',
    industry: 'Real estate',
    platform: 'meta',
    objective: 'lead_generation',
    research: 'apartments',
  },
  {
    key: 'food',
    industry: 'Restaurants',
    platform: 'snapchat',
    objective: 'awareness',
    research: 'restaurants',
  },
  {
    key: 'b2b',
    industry: 'B2B services',
    platform: 'google',
    objective: 'lead_generation',
    research: 'accounting software',
  },
  {
    key: 'edu',
    industry: 'Education',
    platform: 'tiktok',
    objective: 'lead_generation',
    research: 'language courses',
  },
  {
    key: 'app',
    industry: 'Mobile applications',
    platform: 'tiktok',
    objective: 'app_installs',
    research: 'fitness apps',
  },
];

interface Journey {
  i: Industry;
  owner: TestUser;
  company: { id: string };
  campaign: CampaignView;
  connection: AdConnectionView;
  leads: number;
}

describe('Phase 23: complete customer journeys across industries', () => {
  let app: INestApplication;
  let server: App;
  let pool: pg.Pool;
  let llm: MockLlmProvider;
  const journeys: Journey[] = [];
  const path = (url: string) => {
    const u = new URL(url);
    return `${u.pathname}${u.search}`;
  };
  const send = (u: TestUser, method: 'post' | 'put' | 'patch', p: string, body: object = {}) =>
    u.agent[method](p).set('x-csrf-token', u.csrf).send(body);
  const ok = async (res: Promise<{ status: number; body: unknown }>, step: string) => {
    const r = await res;
    if (r.status >= 300) throw new Error(`${step}: ${String(r.status)} ${JSON.stringify(r.body)}`);
    return r.body;
  };

  async function journey(i: Industry): Promise<Journey> {
    const owner = await registerUser(server, `j-${i.key}`);
    const company = await createCompany(owner, `Journey ${i.industry}`);
    const b = `/api/v1/companies/${company.id}`;

    // 1. Onboarding: company profile and brand kit.
    await ok(
      send(owner, 'put', `${b}/resources/company_profile/singleton`, {
        data: {
          industry: i.industry,
          description: `Synthetic test company for ${i.industry}.`,
          markets: ['SA'],
          languages: ['ar', 'en'],
        },
      }),
      'profile',
    );
    await ok(
      send(owner, 'put', `${b}/resources/brand_kit/singleton`, {
        data: { voice: 'Clear, warm and direct.', toneAttributes: ['friendly'] },
      }),
      'brand kit',
    );
    // 2. Market research (no external URLs: competitors and notes only).
    await ok(
      send(owner, 'post', `${b}/research/reports/generate`, {
        type: 'market',
        subject: i.research,
      }),
      'research',
    );
    // 3. Strategy and 5. campaign planning.
    const plan = (await ok(
      send(owner, 'post', `${b}/strategy/plans/generate`, {
        name: `${i.industry} launch`,
        objective: i.objective,
        budget: 3000,
        startDate: iso(new Date(Date.now() + 2 * DAY)),
        endDate: iso(new Date(Date.now() + 32 * DAY)),
        withRationale: false,
      }),
      'strategy',
    )) as ResourceRecord;
    // 4. Content: copy, image, composed creative, quality control, approval.
    llm.enqueue({ content: `Discover ${i.research} made simple.` });
    const copy = (await ok(
      send(owner, 'post', `${b}/creative/copy/generate`, {
        name: 'Launch copy',
        channel: 'instagram',
        format: 'caption',
        brief: `Launch offer for ${i.research}`,
        variants: 1,
      }),
      'copy',
    )) as ResourceRecord;
    const img = (
      (await ok(
        send(owner, 'post', `${b}/creative/images/generate`, { prompt: i.research }),
        'image',
      )) as { assets: { id: string }[] }
    ).assets[0];
    const creative = (await ok(
      send(owner, 'post', `${b}/creative/creatives/compose`, {
        name: 'Launch creative',
        copySetId: copy.id,
        variantIndex: 0,
        imageAssetId: img?.id,
      }),
      'compose',
    )) as ResourceRecord;
    const review = (await ok(
      send(owner, 'patch', `${b}/resources/creative/${creative.id}`, {
        status: 'in_review',
        version: 1,
      }),
      'review',
    )) as ResourceRecord;
    await ok(
      send(owner, 'post', `${b}/creative/creatives/${creative.id}/qc`, {
        manual: {
          rightsCleared: true,
          claimsVerified: true,
          previewedOnPlacement: true,
          targetingAppropriate: true,
        },
      }),
      'qc',
    );
    await ok(
      send(owner, 'patch', `${b}/resources/creative/${creative.id}`, {
        status: 'approved',
        version: review.version,
      }),
      'approve creative',
    );
    // Spend controls, then connect the (mock) ad account.
    await ok(
      send(owner, 'put', `${b}/spend-controls`, {
        currency: 'USD',
        committedBudgetLimit: 5000,
        maxDailyBudget: 200,
        requireSeparateApprover: false,
        version: 0,
      }),
      'spend controls',
    );
    const start = (await ok(
      send(owner, 'post', `${b}/integrations/${i.platform}/connect`),
      'connect',
    )) as { authorizeUrl: string };
    const consent = await owner.agent.get(path(start.authorizeUrl)).expect(302);
    await owner.agent.get(path(consent.headers.location as string)).expect(302);
    const connection = (
      (await owner.agent.get(`${b}/integrations/connections`).expect(200)).body as {
        data: AdConnectionView[];
      }
    ).data[0] as AdConnectionView;
    // 6. Campaign creation and approval-gated launch.
    const draft = (await ok(
      send(owner, 'post', `${b}/campaigns`, {
        name: `${i.industry} launch`,
        objective: i.objective,
        connectionId: connection.id,
        planId: plan.id,
        creativeIds: [creative.id],
        dailyBudget: 100,
        totalBudget: 3000,
      }),
      'campaign',
    )) as CampaignView;
    const pending = (await ok(
      send(owner, 'post', `${b}/campaigns/${draft.id}/submit`, { version: draft.version }),
      'submit',
    )) as CampaignView;
    expect(pending.status).toBe('pending_approval');
    await ok(
      send(owner, 'post', `${b}/approvals/${pending.approvalId ?? ''}/decision`, {
        decision: 'approve',
      }),
      'launch approval',
    );
    const campaign = (await owner.agent.get(`${b}/campaigns/${draft.id}`).expect(200))
      .body as CampaignView;
    // 7. Performance monitoring: sync synthetic insights.
    await ok(
      send(owner, 'post', `${b}/integrations/connections/${connection.id}/sync`, {
        from: iso(new Date(Date.now() - 20 * DAY)),
        to: iso(new Date()),
      }),
      'sync',
    );
    const rows = (
      (
        await owner.agent
          .get(
            `${b}/integrations/insights?from=${iso(new Date(Date.now() - 20 * DAY))}&to=${iso(new Date())}`,
          )
          .expect(200)
      ).body as { data: AdInsightRow[] }
    ).data;
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.mock)).toBe(true);
    // 8. CRM: leads attributed to a synced campaign, with funnel outcomes.
    const target = rows[0] as AdInsightRow;
    const statuses = ['new', 'contacted', 'qualified', 'won', 'lost', 'qualified'];
    const csv = [
      'external_id,name,email,status,value,currency,platform,campaign_id,lead_date,booked,attended',
      ...statuses.map(
        (s, n) =>
          `${i.key}-${String(n)},Lead ${String(n)},lead${String(n)}@example.com,${s},${s === 'won' ? '1500' : ''},USD,${i.platform},${target.campaignId},${iso(new Date(Date.now() - (n + 1) * DAY))},${n % 2 ? 'yes' : 'no'},${n % 4 ? 'no' : 'yes'}`,
      ),
    ].join('\n');
    const imported = (await ok(
      send(owner, 'post', `${b}/crm/leads/import`, { csv }),
      'leads',
    )) as LeadImportResult;
    expect(imported.errors).toEqual([]);
    // 9. Reporting.
    await ok(
      send(owner, 'post', `${b}/reports`, {
        title: 'Launch review',
        from: iso(new Date(Date.now() - 20 * DAY)),
        to: iso(new Date()),
      }),
      'analytics report',
    );
    // 10. Optimisation, intelligence and the daily operations plan.
    await ok(send(owner, 'post', `${b}/optimization/run`), 'optimization');
    const intel = (
      (await ok(
        send(owner, 'post', `${b}/intelligence/reports`, { days: 14 }),
        'intelligence',
      )) as {
        data: IntelReportView;
      }
    ).data;
    expect(intel.mock).toBe(true);
    const plan2 = (
      (await ok(send(owner, 'post', `${b}/operations/plans`), 'operations')) as {
        data: ActionPlanView;
      }
    ).data;
    expect(plan2.mock).toBe(true);
    return { i, owner, company, campaign, connection, leads: imported.created };
  }

  beforeAll(async () => {
    ({ app, server } = await createTestApp());
    pool = adminPool();
    llm = app.get(ProviderRegistry).resolve('mock', 'mock-small').provider as MockLlmProvider;
    llm.reset();
  });
  afterAll(async () => {
    await pool.end();
    await app.close();
  });

  it('runs the full lifecycle for seven industries concurrently', async () => {
    const started = Date.now();
    journeys.push(...(await Promise.all(INDUSTRIES.map(journey))));
    const seconds = (Date.now() - started) / 1000;
    for (const j of journeys) {
      expect(['active', 'scheduled']).toContain(j.campaign.status);
      expect(j.campaign.mode).toBe('mock');
      expect(j.leads).toBe(6);
    }
    // A generous ceiling: catches pathological slowdowns, not a benchmark.
    expect(seconds).toBeLessThan(120);
  });

  it('keeps every company isolated from every other', async () => {
    for (const j of journeys)
      for (const other of journeys) {
        if (other === j) continue;
        const b = `/api/v1/companies/${other.company.id}`;
        await j.owner.agent.get(`${b}/campaigns`).expect(403);
        await j.owner.agent.get(`${b}/crm/leads`).expect(403);
        await j.owner.agent.get(`${b}/intelligence/reports`).expect(403);
        await j.owner.agent.get(`${b}/operations/plans`).expect(403);
      }
    // Database view (bypassing HTTP): each company holds exactly its own leads and campaign.
    for (const j of journeys) {
      const { rows } = await pool.query<{ leads: number; campaigns: number; other: number }>(
        `SELECT
           (SELECT count(*)::int FROM leads WHERE company_id = $1) AS leads,
           (SELECT count(*)::int FROM campaigns WHERE company_id = $1) AS campaigns,
           (SELECT count(*)::int FROM leads WHERE company_id = $1 AND external_id NOT LIKE $2) AS other`,
        [j.company.id, `${j.i.key}-%`],
      );
      expect(rows[0]).toEqual({ leads: 6, campaigns: 1, other: 0 });
    }
  });
});
