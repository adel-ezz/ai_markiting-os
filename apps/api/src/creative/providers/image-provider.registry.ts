import { Inject, Injectable } from '@nestjs/common';
import { ErrorCode, type ImageModelInfo, type ImageProviderInfo } from '@amos/shared';
import { AppException } from '../../common/errors/app.exception.js';
import type { ImageProvider } from './image-provider.js';
import { MockImageProvider } from './mock-image.provider.js';
import { ENV, type Env } from '../../config/env.js';
import { parseMediaCatalog } from '../../ai/providers/media-catalog.js';
import { GeminiImageProvider } from './gemini-image.provider.js';
import { OpenAiImageProvider } from './openai-image.provider.js';

/**
 * Available image providers. The mock is always registered; real adapters only when listed in
 * IMAGE_PROVIDERS, with the models and prices of IMAGE_MODELS_<PROVIDER>.
 */
@Injectable()
export class ImageProviderRegistry {
  private readonly providers = new Map<string, ImageProvider>();

  constructor(@Inject(ENV) env: Env) {
    this.register(new MockImageProvider());
    const timeoutMs = env.AI_PROVIDER_TIMEOUT_MS;
    const models = (spec: string | undefined) =>
      parseMediaCatalog(spec).map((m) => ({ id: m.id, microsPerImage: m.micros }));
    for (const id of env.IMAGE_PROVIDERS) {
      if (id === 'openai')
        this.register(
          new OpenAiImageProvider({ timeoutMs, models: models(env.IMAGE_MODELS_OPENAI) }),
        );
      if (id === 'gemini')
        this.register(
          new GeminiImageProvider({ timeoutMs, models: models(env.IMAGE_MODELS_GEMINI) }),
        );
    }
  }

  get(id: string): ImageProvider | undefined {
    return this.providers.get(id);
  }

  register(provider: ImageProvider): void {
    this.providers.set(provider.id, provider);
  }

  list(): ImageProviderInfo[] {
    return [...this.providers.values()].map((p) => ({
      id: p.id,
      mock: p.mock,
      requiresCredential: p.requiresCredential === true,
      models: p.models(),
    }));
  }

  resolve(providerId: string, modelId: string): { provider: ImageProvider; model: ImageModelInfo } {
    const provider = this.providers.get(providerId);
    const model = provider?.models().find((m) => m.id === modelId);
    if (!provider || !model)
      throw new AppException(
        ErrorCode.AI_PROVIDER_UNAVAILABLE,
        'The configured image provider or model is not available.',
      );
    return { provider, model };
  }
}
