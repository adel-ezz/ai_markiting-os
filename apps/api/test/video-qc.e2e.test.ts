import type { INestApplication } from '@nestjs/common';
import type pg from 'pg';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { QC_MANUAL_ITEMS, type ResourceRecord } from '@amos/shared';
import { ProviderRegistry } from '../src/ai/providers/provider-registry.js';
import type { MockLlmProvider } from '../src/ai/providers/mock-llm.provider.js';
import { VideoProviderRegistry } from '../src/video/providers/video-provider.registry.js';
import type { MockVideoProvider } from '../src/video/providers/mock-video.provider.js';
import { RenderError, VideoRenderer } from '../src/video/video-renderer.js';
import {
  addMember,
  adminPool,
  createCompany,
  createTestApp,
  errorCode,
  registerUser,
  type TestUser,
} from './helpers.js';

const allManual = (v: boolean) => Object.fromEntries(QC_MANUAL_ITEMS.map((k) => [k, v]));

describe('Phase 06: video production and creative QC', () => {
  let app: INestApplication;
  let server: App;
  let pool: pg.Pool;
  let owner: TestUser, marketer: TestUser, creative: TestUser;
  let A: { id: string };
  let llm: MockLlmProvider;
  let videos: MockVideoProvider;
  let renderer: VideoRenderer;
  let vertical: ResourceRecord;
  const base = () => `/api/v1/companies/${A.id}`;
  const post = (u: TestUser, path: string, body: object) =>
    u.agent.post(path).set('x-csrf-token', u.csrf).send(body);
  const patch = (u: TestUser, kind: string, id: string, body: object) =>
    u.agent.patch(`${base()}/resources/${kind}/${id}`).set('x-csrf-token', u.csrf).send(body);

  async function creativeFor(videoProjectId: string, text = 'Cold brew, done right.') {
    llm.reset();
    llm.enqueue({ content: text });
    const set = (
      await post(creative, `${base()}/creative/copy/generate`, {
        name: 'Caption set',
        channel: 'tiktok',
        format: 'caption',
        brief: 'Cold brew for students at night',
        variants: 1,
      }).expect(201)
    ).body as ResourceRecord;
    return (
      await post(creative, `${base()}/creative/creatives/compose`, {
        name: 'Video creative',
        copySetId: set.id,
        variantIndex: 0,
        videoProjectId,
      }).expect(201)
    ).body as ResourceRecord;
  }

  beforeAll(async () => {
    ({ app, server } = await createTestApp());
    pool = adminPool();
    llm = app.get(ProviderRegistry).resolve('mock', 'mock-small').provider as MockLlmProvider;
    videos = app.get(VideoProviderRegistry).resolve('mock', 'mock-video')
      .provider as MockVideoProvider;
    renderer = app.get(VideoRenderer);
    owner = await registerUser(server, 'vq-owner');
    marketer = await registerUser(server, 'vq-marketer');
    creative = await registerUser(server, 'vq-creative');
    A = await createCompany(owner, 'Video Co');
    await addMember(owner, A.id, marketer.email, 'marketer');
    await addMember(owner, A.id, creative.email, 'creative');
    await owner.agent
      .put(`${base()}/resources/brand_kit/singleton`)
      .set('x-csrf-token', owner.csrf)
      .send({ data: { bannedTerms: ['cheap'], colors: ['#0f172a', '#f59e0b'] } })
      .expect(200);
  });
  afterAll(async () => {
    await app.close();
    await pool.end();
  });

  it('renders a video with FFmpeg into the asset library, with subtitles', async () => {
    const res = await post(creative, `${base()}/video/generate`, {
      name: 'Night study',
      prompt: 'Cold brew bottle on a desk at night',
      aspect: '9:16',
      durationSec: 6,
      script: 'Late night? Cold brew keeps you sharp. Brewed slow, ready fast.',
    }).expect(201);
    vertical = res.body as ResourceRecord;
    expect(vertical.status).toBe('rendered');
    expect(vertical.data).toMatchObject({ aspect: '9:16', generatedBy: { mock: true } });
    expect((vertical.data.subtitles as unknown[]).length).toBeGreaterThan(0);
    const assetId = vertical.data.videoAssetId as string;
    const asset = (await creative.agent.get(`${base()}/assets/${assetId}`).expect(200)).body as {
      mimeType: string;
      tags: string[];
    };
    expect(asset.mimeType).toBe('video/webm');
    expect(asset.tags).toContain('mock');
    const vtt = await creative.agent
      .get(`${base()}/video/projects/${vertical.id}/subtitles.vtt`)
      .expect(200);
    expect(vtt.headers['content-type']).toContain('text/vtt');
    expect(vtt.headers['x-content-type-options']).toBe('nosniff');
    expect(vtt.text.startsWith('WEBVTT')).toBe(true);
    const srt = await creative.agent
      .get(`${base()}/video/projects/${vertical.id}/subtitles.srt`)
      .expect(200);
    expect(srt.text).toContain(' --> ');
    // An error from a download route is a JSON envelope, not a file of the download's type.
    const bad = await creative.agent
      .get(`${base()}/video/projects/not-a-uuid/subtitles.vtt`)
      .expect(400);
    expect(bad.headers['content-type']).toContain('application/json');
    expect(bad.headers['content-disposition']).toBeUndefined();
    expect((bad.body as { error: { code: string } }).error.code).toBe('VALIDATION_FAILED');
  });

  it('blocks banned scripts before the provider and records render failures honestly', async () => {
    videos.requests.length = 0;
    expect(
      errorCode(
        await post(creative, `${base()}/video/generate`, {
          name: 'Bad',
          prompt: 'A bottle',
          script: 'So cheap!',
        }),
      ),
    ).toBe('VALIDATION_FAILED');
    expect(videos.requests).toHaveLength(0);
    const original = renderer.render.bind(renderer);
    renderer.render = () =>
      Promise.reject(new RenderError('unavailable', 'FFmpeg is not installed on this server.'));
    try {
      const failed = (
        await post(creative, `${base()}/video/generate`, {
          name: 'No ffmpeg',
          prompt: 'A bottle',
          durationSec: 3,
        }).expect(201)
      ).body as ResourceRecord;
      expect(failed.status).toBe('failed');
      expect(failed.data.renderError).toBe('FFmpeg is not installed on this server.');
    } finally {
      renderer.render = original;
    }
  });

  it('protects generated and system records from edits through the generic API', async () => {
    expect(
      errorCode(await post(owner, `${base()}/resources/video_project`, { name: 'Fake', data: {} })),
    ).toBe('FORBIDDEN');
    expect(
      errorCode(
        await post(owner, `${base()}/resources/qc_review`, {
          name: 'Fake QC',
          status: 'passed',
          data: {},
        }),
      ),
    ).toBe('FORBIDDEN');
    expect(
      errorCode(
        await patch(owner, 'video_project', vertical.id, { data: { aspect: '16:9' }, version: 1 }),
      ),
    ).toBe('FORBIDDEN');
    await patch(owner, 'video_project', vertical.id, { name: 'Renamed', version: 1 }).expect(200);
  });

  it('cannot approve a creative without a passing QC review of its exact version', async () => {
    const c = await creativeFor(vertical.id);
    const v2 = (
      await patch(creative, 'creative', c.id, { status: 'in_review', version: 1 }).expect(200)
    ).body as ResourceRecord;
    expect(
      errorCode(await patch(owner, 'creative', c.id, { status: 'approved', version: v2.version })),
    ).toBe('QC_NOT_PASSED');
    // QC needs content:approve
    expect(
      errorCode(
        await post(marketer, `${base()}/creative/creatives/${c.id}/qc`, {
          manual: allManual(true),
        }),
      ),
    ).toBe('FORBIDDEN');
    // Manual checklist incomplete → failed review
    const failed = (
      await post(owner, `${base()}/creative/creatives/${c.id}/qc`, {
        manual: allManual(false),
      }).expect(201)
    ).body as ResourceRecord;
    expect(failed.status).toBe('failed');
    expect(
      errorCode(await patch(owner, 'creative', c.id, { status: 'approved', version: v2.version })),
    ).toBe('QC_NOT_PASSED');
    const passed = (
      await post(owner, `${base()}/creative/creatives/${c.id}/qc`, {
        manual: allManual(true),
        notes: 'Checked on a phone.',
      }).expect(201)
    ).body as ResourceRecord;
    expect(passed.status).toBe('passed');
    const codes = (passed.data.automated as { code: string; passed: boolean }[]).map((x) => x.code);
    expect(codes).toEqual(
      expect.arrayContaining([
        'brand_compliant',
        'within_length',
        'subtitles_present',
        'aspect_fits_channel',
        'mock_content',
      ]),
    );
    // Changing content in the approval request is refused
    expect(
      errorCode(
        await patch(owner, 'creative', c.id, {
          status: 'approved',
          data: { text: 'Swapped!' },
          version: v2.version,
        }),
      ),
    ).toBe('INVALID_STATUS_TRANSITION');
    // An edit after QC makes the review stale
    const edited = (
      await patch(creative, 'creative', c.id, {
        data: { text: 'Cold brew, done better.' },
        version: v2.version,
      }).expect(200)
    ).body as ResourceRecord;
    expect(
      errorCode(
        await patch(owner, 'creative', c.id, { status: 'approved', version: edited.version }),
      ),
    ).toBe('QC_NOT_PASSED');
    await post(owner, `${base()}/creative/creatives/${c.id}/qc`, {
      manual: allManual(true),
    }).expect(201);
    const approved = (
      await patch(owner, 'creative', c.id, { status: 'approved', version: edited.version }).expect(
        200,
      )
    ).body as ResourceRecord;
    expect(approved.status).toBe('approved');
    const latest = (await owner.agent.get(`${base()}/creative/creatives/${c.id}/qc`).expect(200))
      .body as {
      data: ResourceRecord;
    };
    expect(latest.data.data.creativeVersion).toBe(edited.version);
    const { rows } = await pool.query(
      `SELECT actor_user_id FROM audit_events WHERE company_id=$1 AND action='resource.status' AND target_id=$2 AND metadata->>'to'='approved'`,
      [A.id, c.id],
    );
    expect(rows).toHaveLength(1);
  });

  it('fails QC for wrong aspect ratios and off-brand or over-long copy', async () => {
    const landscape = (
      await post(creative, `${base()}/video/generate`, {
        name: 'Wide',
        prompt: 'A bottle',
        aspect: '16:9',
        durationSec: 3,
        script: 'Wide shot.',
      }).expect(201)
    ).body as ResourceRecord;
    const c = await creativeFor(landscape.id, 'x'.repeat(200));
    const r = (
      await patch(creative, 'creative', c.id, { status: 'in_review', version: 1 }).expect(200)
    ).body as ResourceRecord;
    const review = (
      await post(owner, `${base()}/creative/creatives/${c.id}/qc`, {
        manual: allManual(true),
      }).expect(201)
    ).body as ResourceRecord;
    const failedCodes = (review.data.automated as { code: string; passed: boolean }[])
      .filter((x) => !x.passed)
      .map((x) => x.code);
    expect(review.status).toBe('failed');
    expect(failedCodes).toEqual(expect.arrayContaining(['aspect_fits_channel', 'within_length']));
    expect(
      errorCode(await patch(owner, 'creative', c.id, { status: 'approved', version: r.version })),
    ).toBe('QC_NOT_PASSED');
  });

  it('requires the creative to be in review before QC', async () => {
    const c = await creativeFor(vertical.id);
    expect(
      errorCode(
        await post(owner, `${base()}/creative/creatives/${c.id}/qc`, { manual: allManual(true) }),
      ),
    ).toBe('INVALID_STATUS_TRANSITION');
  });
});
