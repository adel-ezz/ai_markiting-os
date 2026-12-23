import { Injectable } from '@nestjs/common';
import type { AiCapabilityReadiness, AiReadiness, Permission } from '@amos/shared';
import type { RequestMeta } from '../common/http/request-meta.js';
import { BudgetService } from '../ai/budget.service.js';
import { ProviderRegistry } from '../ai/providers/provider-registry.js';
import { CreativeService } from '../creative/creative.service.js';
import { ImageProviderRegistry } from '../creative/providers/image-provider.registry.js';
import { KnowledgeService } from '../knowledge/knowledge.service.js';
import { LicenseService } from '../licensing/license.service.js';
import { SecretsService } from '../secrets/secrets.service.js';
import { VideoProviderRegistry } from '../video/providers/video-provider.registry.js';
import { VideoService } from '../video/video.service.js';

interface Actor {
  companyId: string;
  userId: string;
  permissions: readonly Permission[];
  meta: RequestMeta;
}

/**
 * Reports, per AI capability, whether a real provider call could be made for this company:
 * adapter registered, model known, company credential stored for that provider, licence feature.
 * Purely local checks; it never calls a provider and never states that a call was verified.
 */
@Injectable()
export class AiReadinessService {
  constructor(
    private readonly budget: BudgetService,
    private readonly llm: ProviderRegistry,
    private readonly images: ImageProviderRegistry,
    private readonly videos: VideoProviderRegistry,
    private readonly creative: CreativeService,
    private readonly video: VideoService,
    private readonly knowledge: KnowledgeService,
    private readonly secrets: SecretsService,
    private readonly license: LicenseService,
  ) {}

  async readiness(actor: Actor): Promise<AiReadiness> {
    const reader = { companyId: actor.companyId, userId: actor.userId };
    const ai = await this.budget.getSettings(reader);
    const img = await this.creative.imageSettings(actor);
    const vid = await this.video.settings(actor);
    const licensed = this.license.hasFeature('real_ai_providers');

    const check = async (
      capability: AiCapabilityReadiness['capability'],
      providerId: string,
      modelId: string,
      provider:
        | { mock: boolean; requiresCredential?: boolean; models(): readonly { id: string }[] }
        | undefined,
      secretId: string | null,
    ): Promise<AiCapabilityReadiness> => {
      const issues: string[] = [];
      const requiresCredential = provider?.requiresCredential === true;
      if (!provider) issues.push('provider_not_enabled_on_server');
      else if (!provider.models().some((m) => m.id === modelId))
        issues.push('model_not_in_catalog');
      let credentialReady = false;
      if (requiresCredential) {
        const meta = secretId
          ? await this.secrets.describe(actor.companyId, actor.userId, secretId)
          : null;
        credentialReady = meta?.provider === providerId;
        if (!secretId || !meta) issues.push('credential_missing');
        else if (!credentialReady) issues.push('credential_provider_mismatch');
        if (!licensed) issues.push('license_feature_missing');
      }
      if (provider?.mock) issues.push('mock_provider_selected');
      if (capability === 'text' && !ai.enabled) issues.push('ai_disabled');
      return {
        capability,
        provider: providerId,
        model: modelId,
        registered: !!provider,
        mock: provider?.mock ?? false,
        requiresCredential,
        credentialReady,
        ready: !!provider && !provider.mock && issues.length === 0,
        issues,
      };
    };

    const capabilities = [
      await check('text', ai.provider, ai.model, this.llm.get(ai.provider), ai.credentialSecretId),
      await check(
        'image',
        img.imageProvider,
        img.imageModel,
        this.images.get(img.imageProvider),
        img.credentialSecretId || null,
      ),
      await check(
        'video',
        vid.videoProvider,
        vid.videoModel,
        this.videos.get(vid.videoProvider),
        vid.credentialSecretId || null,
      ),
      {
        capability: 'embedding' as const,
        provider: 'local',
        model: this.knowledge.embedder.model,
        registered: true,
        mock: false,
        requiresCredential: false,
        credentialReady: true,
        ready: true,
        issues: [],
      },
    ];
    const real = (list: { id: string; mock: boolean }[]) =>
      list.filter((p) => !p.mock).map((p) => p.id);
    return {
      capabilities,
      available: {
        text: real(this.llm.list()),
        image: real(this.images.list()),
        video: real(this.videos.list()),
      },
    };
  }
}
