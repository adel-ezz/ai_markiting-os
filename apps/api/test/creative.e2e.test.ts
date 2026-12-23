import type { INestApplication } from '@nestjs/common';
import type pg from 'pg';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ResourceRecord } from '@amos/shared';
import { ProviderRegistry } from '../src/ai/providers/provider-registry.js';
import type { MockLlmProvider } from '../src/ai/providers/mock-llm.provider.js';
import { ImageProviderRegistry } from '../src/creative/providers/image-provider.registry.js';
import type { ImageProvider } from '../src/creative/providers/image-provider.js';
import type { MockImageProvider } from '../src/creative/providers/mock-image.provider.js';
import {
  addMember,
  adminPool,
  createCompany,
  createTestApp,
  errorCode,
  registerUser,
  type TestUser,
} from './helpers.js';

interface CopyVariant {
  text: string;
  length: number;
  withinLimit: boolean;
  brand: { compliant: boolean; issues: { code: string }[] };
}

describe('Phase 05: creative design and image production', () => {
  let app: INestApplication;
  let server: App;
  let pool: pg.Pool;
  let owner: TestUser, marketer: TestUser, creative: TestUser, analyst: TestUser, other: TestUser;
  let A: { id: string }, B: { id: string };
  let llm: MockLlmProvider;
  let images: MockImageProvider;
  const base = (c = A) => `/api/v1/companies/${c.id}`;
  const post = (u: TestUser, path: string, body: object) =>
    u.agent.post(path).set('x-csrf-token', u.csrf).send(body);

  beforeAll(async () => {
    ({ app, server } = await createTestApp());
    pool = adminPool();
    llm = app.get(ProviderRegistry).resolve('mock', 'mock-small').provider as MockLlmProvider;
    images = app.get(ImageProviderRegistry).resolve('mock', 'mock-image')
      .provider as MockImageProvider;
    owner = await registerUser(server, 'cr-owner');
    marketer = await registerUser(server, 'cr-marketer');
    creative = await registerUser(server, 'cr-creative');
    analyst = await registerUser(server, 'cr-analyst');
    other = await registerUser(server, 'cr-other');
    A = await createCompany(owner, 'Creative Co');
    B = await createCompany(other, 'Other Creative Co');
    await addMember(owner, A.id, marketer.email, 'marketer');
    await addMember(owner, A.id, creative.email, 'creative');
    await addMember(owner, A.id, analyst.email, 'analyst');
    await owner.agent
      .put(`${base()}/resources/brand_kit/singleton`)
      .set('x-csrf-token', owner.csrf)
      .send({
        data: { bannedTerms: ['cheap'], colors: ['#112233', '#ddeeff'], disclaimer: 'T&C apply.' },
      })
      .expect(200);
  });
  afterAll(async () => {
    await app.close();
    await pool.end();
  });

  it('generates copy variants with brand checks and channel length limits', async () => {
    llm.reset();
    llm.enqueue(
      { content: 'Great coffee. T&C apply.' },
      { content: 'So cheap you will cry. T&C apply.' },
      { content: 'x'.repeat(60) },
    );
    const res = await post(creative, `${base()}/creative/copy/generate`, {
      name: 'Launch headlines',
      channel: 'google',
      format: 'headline',
      brief: 'Launch of our espresso machine for home baristas',
      variants: 3,
    }).expect(201);
    const set = res.body as ResourceRecord;
    const variants = set.data.variants as CopyVariant[];
    expect(set.data.limit).toBe(30);
    expect(variants).toHaveLength(3);
    expect(variants[0]).toMatchObject({ withinLimit: true, brand: { compliant: true } });
    expect(variants[1]?.brand.compliant).toBe(false);
    expect(variants[1]?.brand.issues.map((i) => i.code)).toContain('banned_term');
    expect(variants[2]).toMatchObject({ length: 60, withinLimit: false });
    expect(set.data.generatedBy).toMatchObject({ provider: 'mock', mock: true });
    // Every model call ran without tools and with the brand kit as untrusted data.
    expect(llm.requests.every((r) => r.tools.length === 0)).toBe(true);
    expect(llm.requests[0]?.messages.some((m) => m.content.includes('UNTRUSTED_DATA'))).toBe(true);
  });

  it('enforces permissions and tenant isolation on copy generation', async () => {
    const body = {
      name: 'Ad copy',
      channel: 'meta',
      format: 'headline',
      brief: 'Something to write',
    };
    expect(errorCode(await post(analyst, `${base()}/creative/copy/generate`, body))).toBe(
      'FORBIDDEN',
    );
    expect(errorCode(await post(other, `${base()}/creative/copy/generate`, body))).toBe(
      'TENANT_ACCESS_DENIED',
    );
    const foreign = (
      await post(other, `${base(B)}/resources/audience`, { name: 'Secret', data: {} }).expect(201)
    ).body as ResourceRecord;
    expect(
      errorCode(
        await post(marketer, `${base()}/creative/copy/generate`, {
          ...body,
          audienceIds: [foreign.id],
        }),
      ),
    ).toBe('NOT_FOUND');
    expect(
      errorCode(await post(marketer, `${base()}/creative/copy/generate`, { ...body, variants: 9 })),
    ).toBe('VALIDATION_FAILED');
  });

  it('generates images through the configured provider into the secure asset library', async () => {
    images.requests.length = 0;
    const res = await post(creative, `${base()}/creative/images/generate`, {
      prompt: 'Espresso machine on a marble counter',
      size: '1080x1920',
      count: 2,
    }).expect(201);
    const body = res.body as {
      mock: boolean;
      assets: { id: string; mimeType: string; source: string; tags: string[] }[];
    };
    expect(body.mock).toBe(true);
    expect(body.assets).toHaveLength(2);
    expect(body.assets[0]).toMatchObject({ mimeType: 'image/png', source: 'generated' });
    expect(body.assets[0]?.tags).toEqual(['ai-generated', 'mock']);
    expect(images.requests[0]).toMatchObject({
      size: '1080x1920',
      palette: ['#112233', '#ddeeff'],
    });
    const dl = await creative.agent
      .get(`${base()}/assets/${body.assets[0]?.id ?? ''}/content`)
      .expect(200);
    expect(dl.headers['content-type']).toContain('image/png');
    const { rows } = await pool.query(
      `SELECT cost_micros FROM ai_usage WHERE company_id=$1 AND feature='image'`,
      [A.id],
    );
    expect(rows.map((r: { cost_micros: string }) => Number(r.cost_micros))).toContain(80_000);
  });

  it('rejects banned prompts before calling the provider and releases budget on failure', async () => {
    images.requests.length = 0;
    const bad = await post(creative, `${base()}/creative/images/generate`, {
      prompt: 'A cheap looking machine',
    });
    expect(errorCode(bad)).toBe('VALIDATION_FAILED');
    expect(images.requests).toHaveLength(0);
    images.failNext = true;
    expect(
      errorCode(await post(creative, `${base()}/creative/images/generate`, { prompt: 'A mug' })),
    ).toBe('AI_PROVIDER_UNAVAILABLE');
    const { rows } = await pool.query(
      'SELECT count(*)::int AS n FROM ai_budget_reservations WHERE company_id=$1',
      [A.id],
    );
    expect(rows[0]).toEqual({ n: 0 });
  });

  it('never stores provider output that is not an allowed image type', async () => {
    const evil: ImageProvider = {
      id: 'evil',
      mock: true,
      models: () => [{ id: 'evil-1', microsPerImage: 1 }],
      generate: () =>
        Promise.resolve([
          { bytes: Buffer.from('<svg onload="alert(1)"></svg>'), mimeType: 'image/png' },
        ]),
    };
    app.get(ImageProviderRegistry).register(evil);
    // Swapping providers is configuration only (no code change), and needs ai:settings.
    expect(
      errorCode(
        await creative.agent
          .put(`${base()}/resources/creative_settings/singleton`)
          .set('x-csrf-token', creative.csrf)
          .send({ data: { imageProvider: 'evil', imageModel: 'evil-1' } }),
      ),
    ).toBe('FORBIDDEN');
    await owner.agent
      .put(`${base()}/resources/creative_settings/singleton`)
      .set('x-csrf-token', owner.csrf)
      .send({ data: { imageProvider: 'evil', imageModel: 'evil-1' } })
      .expect(200);
    const res = await post(creative, `${base()}/creative/images/generate`, {
      prompt: 'A mug',
    }).expect(201);
    expect(res.body).toMatchObject({
      provider: 'evil',
      assets: [],
      rejected: [{ index: 0, code: 'UNSUPPORTED_MEDIA_TYPE' }],
    });
    await owner.agent
      .put(`${base()}/resources/creative_settings/singleton`)
      .set('x-csrf-token', owner.csrf)
      .send({ data: { imageProvider: 'nope', imageModel: 'x' } })
      .expect(200);
    expect(
      errorCode(await post(creative, `${base()}/creative/images/generate`, { prompt: 'A mug' })),
    ).toBe('AI_PROVIDER_UNAVAILABLE');
    await owner.agent
      .put(`${base()}/resources/creative_settings/singleton`)
      .set('x-csrf-token', owner.csrf)
      .send({ data: { imageProvider: 'mock', imageModel: 'mock-image' } })
      .expect(200);
  });

  it('composes creatives from variants; only content approvers can approve', async () => {
    llm.reset();
    llm.enqueue({ content: 'Brew better. T&C apply.' }, { content: 'Wake up! T&C apply.' });
    const set = (
      await post(creative, `${base()}/creative/copy/generate`, {
        name: 'Captions',
        channel: 'instagram',
        format: 'caption',
        brief: 'Morning coffee ritual for busy people',
        variants: 2,
      }).expect(201)
    ).body as ResourceRecord;
    const img = (
      (
        await post(creative, `${base()}/creative/images/generate`, {
          prompt: 'Morning mug',
        }).expect(201)
      ).body as { assets: { id: string }[] }
    ).assets[0];
    const tpl = (
      await post(creative, `${base()}/resources/design_template`, {
        name: 'Story',
        data: { size: '1080x1920', layout: 'image_full' },
      }).expect(201)
    ).body as ResourceRecord;
    const make = (variantIndex: number, name: string) =>
      post(creative, `${base()}/creative/creatives/compose`, {
        name,
        copySetId: set.id,
        variantIndex,
        imageAssetId: img?.id,
        templateId: tpl.id,
      });
    const a = (await make(0, 'Variant A').expect(201)).body as ResourceRecord;
    const b = (await make(1, 'Variant B').expect(201)).body as ResourceRecord;
    expect(a.data).toMatchObject({ text: 'Brew better. T&C apply.', brand: { compliant: true } });
    expect(b.data.variantIndex).toBe(1);
    expect(errorCode(await make(4, 'Missing'))).toBe('VALIDATION_FAILED');

    const patch = (u: TestUser, status: string, version: number) =>
      u.agent
        .patch(`${base()}/resources/creative/${a.id}`)
        .set('x-csrf-token', u.csrf)
        .send({ status, version });
    const r = (await patch(creative, 'in_review', 1).expect(200)).body as ResourceRecord;
    expect(errorCode(await patch(creative, 'approved', r.version))).toBe('FORBIDDEN');
    expect(errorCode(await patch(marketer, 'approved', r.version))).toBe('FORBIDDEN');
    // Phase 06: approval also needs a passing QC review of this exact version.
    expect(errorCode(await patch(owner, 'approved', r.version))).toBe('QC_NOT_PASSED');
    await post(owner, `${base()}/creative/creatives/${a.id}/qc`, {
      manual: {
        rightsCleared: true,
        claimsVerified: true,
        previewedOnPlacement: true,
        targetingAppropriate: true,
      },
    }).expect(201);
    await patch(owner, 'approved', r.version).expect(200);
  });

  it('lists image providers with their mock label', async () => {
    const res = await analyst.agent.get(`${base()}/creative/image-providers`).expect(200);
    expect((res.body as { data: { id: string; mock: boolean }[] }).data).toContainEqual(
      expect.objectContaining({ id: 'mock', mock: true }),
    );
  });
});
