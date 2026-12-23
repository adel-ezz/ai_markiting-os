import { Inject, Injectable } from '@nestjs/common';
import { ENV, type Env } from '../../config/env.js';
import { parseMediaCatalog } from '../../ai/providers/media-catalog.js';
import { GeminiVideoProvider } from './gemini-video.provider.js';
import { ErrorCode } from '@amos/shared';
import { AppException } from '../../common/errors/app.exception.js';
import { MockVideoProvider } from './mock-video.provider.js';
import type { VideoModelInfo, VideoProvider } from './video-provider.js';

@Injectable()
export class VideoProviderRegistry {
  private readonly providers = new Map<string, VideoProvider>();

  constructor(@Inject(ENV) env: Env) {
    this.register(new MockVideoProvider());
    if (env.VIDEO_PROVIDERS.includes('gemini'))
      this.register(
        new GeminiVideoProvider({
          timeoutMs: env.AI_PROVIDER_TIMEOUT_MS,
          jobTimeoutMs: env.VIDEO_JOB_TIMEOUT_MS,
          models: parseMediaCatalog(env.VIDEO_MODELS_GEMINI).map((m) => ({
            id: m.id,
            microsPerSecond: m.micros,
          })),
        }),
      );
  }

  get(id: string): VideoProvider | undefined {
    return this.providers.get(id);
  }

  register(provider: VideoProvider): void {
    this.providers.set(provider.id, provider);
  }

  list() {
    return [...this.providers.values()].map((p) => ({
      id: p.id,
      mock: p.mock,
      requiresCredential: p.requiresCredential === true,
      models: p.models(),
    }));
  }

  resolve(providerId: string, modelId: string): { provider: VideoProvider; model: VideoModelInfo } {
    const provider = this.providers.get(providerId);
    const model = provider?.models().find((m) => m.id === modelId);
    if (!provider || !model)
      throw new AppException(
        ErrorCode.AI_PROVIDER_UNAVAILABLE,
        'The configured video provider or model is not available.',
      );
    return { provider, model };
  }
}
