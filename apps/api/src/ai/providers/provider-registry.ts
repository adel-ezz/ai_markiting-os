import { Inject, Injectable } from '@nestjs/common';
import { ErrorCode } from '@amos/shared';
import { AppException } from '../../common/errors/app.exception.js';
import { ENV, type Env } from '../../config/env.js';
import { AnthropicProvider } from './anthropic.provider.js';
import { parseModelCatalog } from './egress.js';
import { GeminiProvider } from './gemini.provider.js';
import { OpenAiProvider } from './openai.provider.js';
import type { LlmProvider, ModelInfo } from './llm-provider.js';
import { MockLlmProvider } from './mock-llm.provider.js';

/**
 * Registry of available LLM providers. The mock provider is always registered. Real adapters
 * (OpenAI, Anthropic, Gemini) are registered only when listed in AI_PROVIDERS; they use the
 * company's own API key from the secret vault (docs/INTEGRATIONS.md).
 */
@Injectable()
export class ProviderRegistry {
  private readonly providers = new Map<string, LlmProvider>();

  constructor(@Inject(ENV) env: Env) {
    this.register(new MockLlmProvider());
    const timeoutMs = env.AI_PROVIDER_TIMEOUT_MS;
    const models = (spec: string | undefined) => {
      const parsed = parseModelCatalog(spec);
      return parsed ? { models: parsed } : {};
    };
    for (const id of env.AI_PROVIDERS) {
      if (id === 'openai')
        this.register(new OpenAiProvider({ timeoutMs, ...models(env.AI_MODELS_OPENAI) }));
      if (id === 'anthropic')
        this.register(new AnthropicProvider({ timeoutMs, ...models(env.AI_MODELS_ANTHROPIC) }));
      if (id === 'gemini')
        this.register(new GeminiProvider({ timeoutMs, ...models(env.AI_MODELS_GEMINI) }));
    }
  }

  list(): LlmProvider[] {
    return [...this.providers.values()];
  }

  get(providerId: string): LlmProvider | undefined {
    return this.providers.get(providerId);
  }

  register(provider: LlmProvider): void {
    this.providers.set(provider.id, provider);
  }

  ids(): string[] {
    return [...this.providers.keys()];
  }

  resolve(providerId: string, modelId: string): { provider: LlmProvider; model: ModelInfo } {
    const provider = this.providers.get(providerId);
    const model = provider?.models().find((m) => m.id === modelId);
    if (!provider || !model) {
      throw new AppException(
        ErrorCode.AI_PROVIDER_UNAVAILABLE,
        'The configured AI provider or model is not available.',
      );
    }
    return { provider, model };
  }
}
