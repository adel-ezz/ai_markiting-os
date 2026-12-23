import { Injectable } from '@nestjs/common';
import {
  buildSubtitles,
  ErrorCode,
  Permission,
  toSrt,
  toWebVtt,
  type Aspect,
  type ResourceRecord,
  type SubtitleCue,
  type VideoGenerateRequest,
} from '@amos/shared';
import { AppException } from '../common/errors/app.exception.js';
import { AuditService } from '../audit/audit.service.js';
import { Db } from '../database/db.service.js';
import { BudgetService } from '../ai/budget.service.js';
import { redactPii } from '../ai/guardrails.js';
import { AssetsService } from '../assets/assets.service.js';
import { BrandService } from '../brand/brand.service.js';
import { ResourcesService, type ResourceActor } from '../resources/resources.service.js';
import { SecretsService } from '../secrets/secrets.service.js';
import { mediaCredential } from '../creative/media-credential.js';
import { VideoProviderRegistry } from './providers/video-provider.registry.js';
import { RenderError, VideoRenderer } from './video-renderer.js';

/**
 * Video production (ADR-0016): provider output (finished video or storyboard frames) is metered
 * against the AI budget, frames are rendered locally by FFmpeg, every stored file goes through the
 * secure asset pipeline, and subtitles are generated from the script for accessibility.
 */
@Injectable()
export class VideoService {
  constructor(
    private readonly db: Db,
    private readonly audit: AuditService,
    private readonly budget: BudgetService,
    private readonly brand: BrandService,
    private readonly assets: AssetsService,
    private readonly resources: ResourcesService,
    private readonly providers: VideoProviderRegistry,
    private readonly renderer: VideoRenderer,
    private readonly secrets: SecretsService,
  ) {}

  async generate(actor: ResourceActor, req: VideoGenerateRequest): Promise<ResourceRecord> {
    for (const p of [Permission.AI_USE, Permission.ASSETS_MANAGE])
      if (!actor.permissions.includes(p))
        throw new AppException(ErrorCode.FORBIDDEN, 'Your role does not allow video generation.');
    let aspect: Aspect = req.aspect;
    let durationSec = req.durationSec;
    let motion = { fps: 24, fadeInSec: 0.5, fadeOutSec: 0.5 };
    let prompt = req.prompt;
    if (req.motionTemplateId) {
      const tpl = await this.resources.get(actor, 'motion_template', req.motionTemplateId);
      const d = tpl.data as {
        aspect: Aspect;
        durationSec: number;
        fps: number;
        fadeInSec: number;
        fadeOutSec: number;
        styleNotes: string;
      };
      aspect = d.aspect;
      durationSec = d.durationSec;
      motion = { fps: d.fps, fadeInSec: d.fadeInSec, fadeOutSec: d.fadeOutSec };
      if (d.styleNotes) prompt = `${prompt}\nStyle: ${d.styleNotes}`;
    }
    const check = await this.brand.check(actor, `${prompt}\n${req.script}`);
    const banned = check.issues.filter((i) => i.code === 'banned_term');
    if (banned.length)
      throw new AppException(
        ErrorCode.VALIDATION_FAILED,
        'The prompt or script uses terms banned by the brand kit.',
        banned.map((i) => ({ path: 'prompt', message: `Banned term: ${i.term ?? ''}` })),
      );
    const aiSettings = await this.budget.getSettings(actor);
    if (aiSettings.redactPii) prompt = redactPii(prompt);
    const cfg = await this.settings(actor);
    const { provider, model } = this.providers.resolve(cfg.videoProvider, cfg.videoModel);
    const ctx = await mediaCredential(
      this.secrets,
      actor,
      provider,
      cfg.credentialSecretId,
      'video',
    );
    // Bill what the provider will actually render (some only make fixed clip lengths).
    const cost = model.microsPerSecond * (provider.billedSeconds?.(durationSec) ?? durationSec);
    const reservation = await this.budget.reserve(actor, aiSettings, {
      tokens: 0,
      costMicros: cost,
    });
    const kit = await this.brand.kit(actor);
    let output;
    try {
      output = await provider.generate(
        {
          model: model.id,
          prompt,
          aspect,
          durationSec,
          palette: kit.colors ?? [],
        },
        ctx,
      );
    } catch (err) {
      await this.budget.release(actor, reservation);
      if (err instanceof AppException) throw err;
      throw new AppException(ErrorCode.AI_PROVIDER_UNAVAILABLE, 'The video provider call failed.');
    }
    await this.budget.settle(actor, reservation, {
      provider: provider.id,
      model: model.id,
      feature: 'video',
      inputTokens: 0,
      outputTokens: 0,
      costMicros: cost,
      requestId: actor.meta.requestId,
    });

    let videoAssetId = '';
    let renderError = '';
    try {
      const bytes =
        output.kind === 'video'
          ? output.bytes
          : await this.renderer.render({
              frames: output.frames,
              width: output.width,
              height: output.height,
              durationSec,
              ...motion,
            });
      const asset = await this.assets.upload(actor, {
        originalName: `video-${req.name.replace(/[^\p{L}\p{N}]+/gu, '-').slice(0, 40)}.${output.kind === 'video' ? 'mp4' : 'webm'}`,
        data: bytes,
        tags: ['ai-generated', 'video', provider.mock ? 'mock' : provider.id],
        description: prompt.slice(0, 1000),
        source: 'generated',
      });
      videoAssetId = asset.id;
    } catch (err) {
      renderError =
        err instanceof RenderError || err instanceof AppException
          ? err.message.slice(0, 500)
          : 'Rendering failed.';
    }
    const subtitles = buildSubtitles(req.script, durationSec);
    const project = await this.resources.create(actor, 'video_project', {
      name: req.name,
      status: videoAssetId ? 'rendered' : 'failed',
      data: {
        prompt,
        aspect,
        durationSec,
        language: req.language,
        script: req.script,
        subtitles,
        motionTemplateId: req.motionTemplateId ?? '',
        videoAssetId,
        renderError,
        generatedBy: { provider: provider.id, model: model.id, mock: provider.mock },
      },
    });
    await this.db.tx({ companyId: actor.companyId, userId: actor.userId }, (tx) =>
      this.audit.record(
        tx,
        {
          action: 'video.generate',
          companyId: actor.companyId,
          actorUserId: actor.userId,
          targetType: 'resource',
          targetId: project.id,
          outcome: videoAssetId ? 'success' : 'failure',
          metadata: { provider: provider.id, mock: provider.mock, durationSec, costMicros: cost },
        },
        actor.meta,
      ),
    );
    return project;
  }

  async settings(
    actor: ResourceActor,
  ): Promise<{ videoProvider: string; videoModel: string; credentialSecretId: string }> {
    const s = await this.resources.getSingleton(actor, 'creative_settings');
    const d = (s?.data ?? {}) as {
      videoProvider?: string;
      videoModel?: string;
      credentialSecretId?: string;
    };
    return {
      videoProvider: d.videoProvider ?? 'mock',
      videoModel: d.videoModel ?? 'mock-video',
      credentialSecretId: d.credentialSecretId ?? '',
    };
  }

  async subtitles(
    actor: Omit<ResourceActor, 'meta'>,
    id: string,
    format: 'vtt' | 'srt',
  ): Promise<string> {
    const project = await this.resources.get(actor, 'video_project', id);
    const cues = (project.data.subtitles ?? []) as SubtitleCue[];
    return format === 'vtt' ? toWebVtt(cues) : toSrt(cues);
  }
}
