import { Injectable } from '@nestjs/common';
import {
  copyLimit,
  ErrorCode,
  Permission,
  type BrandCheckResult,
  type ComposeCreativeRequest,
  type CopyGenerateRequest,
  type ImageGenerateRequest,
  type ImageSize,
  type ResourceRecord,
} from '@amos/shared';
import { AppException } from '../common/errors/app.exception.js';
import { AuditService } from '../audit/audit.service.js';
import { Db } from '../database/db.service.js';
import { AiService } from '../ai/ai.service.js';
import { BudgetService } from '../ai/budget.service.js';
import { redactPii } from '../ai/guardrails.js';
import { AssetsService } from '../assets/assets.service.js';
import { BrandService } from '../brand/brand.service.js';
import { ResourcesService, type ResourceActor } from '../resources/resources.service.js';
import { SecretsService } from '../secrets/secrets.service.js';
import { mediaCredential } from './media-credential.js';
import { ImageProviderRegistry } from './providers/image-provider.registry.js';

const MOCK_MARKER = /^\[Mock AI response[^\]]*\]\s*/;

/**
 * Copywriting, image generation and creative composition (ADR-0015). Every text output carries a
 * brand-compliance result and a channel length check; image prompts are brand-checked before any
 * provider call, metered against the AI budget, and provider output is stored only through the
 * secure asset pipeline (content sniffing, malware scan, quota).
 */
@Injectable()
export class CreativeService {
  constructor(
    private readonly db: Db,
    private readonly audit: AuditService,
    private readonly ai: AiService,
    private readonly budget: BudgetService,
    private readonly brand: BrandService,
    private readonly assets: AssetsService,
    private readonly resources: ResourcesService,
    private readonly images: ImageProviderRegistry,
    private readonly secrets: SecretsService,
  ) {}

  private requireAi(actor: ResourceActor) {
    if (!actor.permissions.includes(Permission.AI_USE))
      throw new AppException(ErrorCode.FORBIDDEN, 'Your role does not allow AI features.');
  }

  async generateCopy(actor: ResourceActor, req: CopyGenerateRequest): Promise<ResourceRecord> {
    this.requireAi(actor);
    const limit = copyLimit(req.channel, req.format);
    const sources: { label: string; content: string }[] = [];
    for (const id of new Set(req.productIds)) {
      const p = await this.resources.get(actor, 'product', id);
      sources.push({ label: 'product', content: JSON.stringify({ name: p.name, ...p.data }) });
    }
    for (const id of new Set(req.audienceIds)) {
      const a = await this.resources.get(actor, 'audience', id);
      sources.push({ label: 'audience', content: JSON.stringify({ name: a.name, ...a.data }) });
    }
    const variants: {
      text: string;
      length: number;
      withinLimit: boolean;
      brand: BrandCheckResult;
    }[] = [];
    let generatedBy: { provider: string; model: string; mock: boolean } | null = null;
    for (let i = 0; i < req.variants; i++) {
      const out = await this.ai.generate(actor, {
        feature: 'copywriting',
        instruction: [
          `Write ${req.format.replace('_', ' ')} ad copy for ${req.channel}` +
            (req.objective ? ` (campaign objective: ${req.objective})` : '') +
            ` in ${req.language === 'ar' ? 'Arabic' : 'English'}.`,
          `Hard limit: ${String(limit)} characters. Output only the copy text, no labels or quotes.`,
          `This is variant ${String(i + 1)} of ${String(req.variants)}: use a distinct angle.`,
          `Brief: ${req.brief}`,
        ].join('\n'),
        sources,
        maxOutputTokens: Math.min(2000, Math.ceil(limit / 2) + 64),
      });
      generatedBy = { provider: out.provider, model: out.model, mock: out.mock };
      const text = out.text.trim().slice(0, 10_000);
      // Length is judged on the copy itself; the mock marker is kept in the stored text for honesty.
      const length = text.replace(MOCK_MARKER, '').length;
      variants.push({ text, length, withinLimit: length <= limit, brand: out.brand });
    }
    return this.resources.create(actor, 'copy_set', {
      name: req.name,
      data: {
        channel: req.channel,
        format: req.format,
        objective: req.objective ?? null,
        language: req.language,
        brief: req.brief,
        limit,
        variants,
        generatedBy,
      },
    });
  }

  async imageSettings(
    actor: ResourceActor,
  ): Promise<{ imageProvider: string; imageModel: string; credentialSecretId: string }> {
    const s = await this.resources.getSingleton(actor, 'creative_settings');
    const d = (s?.data ?? {}) as {
      imageProvider?: string;
      imageModel?: string;
      credentialSecretId?: string;
    };
    return {
      imageProvider: d.imageProvider ?? 'mock',
      imageModel: d.imageModel ?? 'mock-image',
      credentialSecretId: d.credentialSecretId ?? '',
    };
  }

  async generateImages(actor: ResourceActor, req: ImageGenerateRequest) {
    this.requireAi(actor);
    if (!actor.permissions.includes(Permission.ASSETS_MANAGE))
      throw new AppException(ErrorCode.FORBIDDEN, 'Your role cannot add assets.');
    let size: ImageSize = req.size;
    let prompt = req.prompt;
    if (req.templateId) {
      const tpl = await this.resources.get(actor, 'design_template', req.templateId);
      const d = tpl.data as { size: ImageSize; styleNotes: string };
      size = d.size;
      if (d.styleNotes) prompt = `${prompt}\nStyle: ${d.styleNotes}`;
    }
    const promptCheck = await this.brand.check(actor, prompt);
    if (promptCheck.issues.some((i) => i.code === 'banned_term'))
      throw new AppException(
        ErrorCode.VALIDATION_FAILED,
        'The prompt uses terms banned by the brand kit.',
        promptCheck.issues
          .filter((i) => i.code === 'banned_term')
          .map((i) => ({ path: 'prompt', message: `Banned term: ${i.term ?? ''}` })),
      );
    const aiSettings = await this.budget.getSettings(actor);
    if (aiSettings.redactPii) prompt = redactPii(prompt);
    const cfg = await this.imageSettings(actor);
    const { provider, model } = this.images.resolve(cfg.imageProvider, cfg.imageModel);
    const ctx = await mediaCredential(
      this.secrets,
      actor,
      provider,
      cfg.credentialSecretId,
      'image',
    );
    const cost = model.microsPerImage * req.count;
    const reservation = await this.budget.reserve(actor, aiSettings, {
      tokens: 0,
      costMicros: cost,
    });
    const kit = await this.brand.kit(actor);
    let outputs;
    try {
      outputs = await provider.generate(
        {
          model: model.id,
          prompt,
          size,
          count: req.count,
          palette: kit.colors ?? [],
        },
        ctx,
      );
    } catch (err) {
      await this.budget.release(actor, reservation);
      if (err instanceof AppException) throw err;
      throw new AppException(ErrorCode.AI_PROVIDER_UNAVAILABLE, 'The image provider call failed.');
    }
    await this.budget.settle(actor, reservation, {
      provider: provider.id,
      model: model.id,
      feature: 'image',
      inputTokens: 0,
      outputTokens: 0,
      costMicros: cost,
      requestId: actor.meta.requestId,
    });
    const saved: unknown[] = [];
    const rejected: { index: number; code: string }[] = [];
    for (const [index, img] of outputs.slice(0, req.count).entries()) {
      try {
        saved.push(
          await this.assets.upload(actor, {
            originalName: `generated-${String(index + 1)}.png`,
            data: img.bytes,
            tags: ['ai-generated', provider.mock ? 'mock' : provider.id],
            description: prompt.slice(0, 1000),
            source: 'generated',
          }),
        );
      } catch (err) {
        rejected.push({ index, code: err instanceof AppException ? err.code : 'FILE_REJECTED' });
      }
    }
    await this.db.tx({ companyId: actor.companyId, userId: actor.userId }, (tx) =>
      this.audit.record(
        tx,
        {
          action: 'creative.image_generate',
          companyId: actor.companyId,
          actorUserId: actor.userId,
          targetType: 'image_provider',
          targetId: provider.id,
          metadata: {
            model: model.id,
            mock: provider.mock,
            requested: req.count,
            saved: saved.length,
            rejected: rejected.length,
            costMicros: cost,
          },
        },
        actor.meta,
      ),
    );
    return { provider: provider.id, model: model.id, mock: provider.mock, assets: saved, rejected };
  }

  async compose(actor: ResourceActor, req: ComposeCreativeRequest): Promise<ResourceRecord> {
    const set = await this.resources.get(actor, 'copy_set', req.copySetId);
    const d = set.data as {
      channel: string;
      format: string;
      variants: { text: string }[];
    };
    const variant = d.variants[req.variantIndex];
    if (!variant)
      throw new AppException(ErrorCode.VALIDATION_FAILED, 'That copy variant does not exist.', [
        { path: 'variantIndex', message: 'Out of range' },
      ]);
    if (req.imageAssetId) await this.assets.get(actor, req.imageAssetId);
    if (req.videoProjectId) {
      const project = await this.resources.get(actor, 'video_project', req.videoProjectId);
      if (project.status !== 'rendered')
        throw new AppException(ErrorCode.VALIDATION_FAILED, 'That video has not been rendered.', [
          { path: 'videoProjectId', message: 'Not rendered' },
        ]);
    }
    if (req.templateId) await this.resources.get(actor, 'design_template', req.templateId);
    const brand = await this.brand.check(actor, variant.text);
    return this.resources.create(actor, 'creative', {
      name: req.name,
      data: {
        channel: d.channel,
        format: d.format,
        text: variant.text,
        copySetId: set.id,
        variantIndex: req.variantIndex,
        imageAssetId: req.imageAssetId ?? '',
        videoProjectId: req.videoProjectId ?? '',
        templateId: req.templateId ?? '',
        brand,
      },
    });
  }
}
