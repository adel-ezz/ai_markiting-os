import OpenAI from 'openai';
import type { ImageModelInfo, ImageSize } from '@amos/shared';
import { egressFetch, providerError, type FetchLike } from '../../ai/providers/egress.js';
import { OPENAI_HOSTS } from '../../ai/providers/openai.provider.js';
import type {
  GeneratedImage,
  ImageProvider,
  ImageRequest,
  MediaCallContext,
} from './image-provider.js';

/** Our placement sizes → the closest size the GPT Image models accept. */
const SIZE: Record<ImageSize, '1024x1024' | '1024x1536' | '1536x1024'> = {
  '1080x1080': '1024x1024',
  '1080x1350': '1024x1536',
  '1080x1920': '1024x1536',
  '1200x628': '1536x1024',
};

/**
 * OpenAI Images adapter (official SDK, `images.generate`, base64 PNG output). Customer-owned key
 * per call; egress limited to api.openai.com; models and prices from IMAGE_MODELS_OPENAI.
 * Contract-tested with a stub, NOT verified against the live API.
 */
export class OpenAiImageProvider implements ImageProvider {
  readonly id = 'openai';
  readonly mock = false;
  readonly requiresCredential = true;
  private readonly fetchImpl: FetchLike;

  constructor(
    private readonly opts: { timeoutMs: number; models: ImageModelInfo[]; fetch?: FetchLike },
  ) {
    this.fetchImpl = egressFetch(OPENAI_HOSTS, opts.fetch);
  }

  models(): ImageModelInfo[] {
    return this.opts.models;
  }

  async generate(request: ImageRequest, ctx: MediaCallContext = {}): Promise<GeneratedImage[]> {
    if (!ctx.apiKey) throw providerError(this.id, 401);
    const client = new OpenAI({
      apiKey: ctx.apiKey,
      fetch: this.fetchImpl,
      timeout: this.opts.timeoutMs,
      maxRetries: 1,
    });
    const palette = request.palette.length
      ? `\nUse this colour palette where it fits: ${request.palette.join(', ')}.`
      : '';
    let res: OpenAI.Images.ImagesResponse;
    try {
      res = await client.images.generate({
        model: request.model,
        prompt: `${request.prompt}${palette}`,
        n: request.count,
        size: SIZE[request.size],
        output_format: 'png',
      });
    } catch (err) {
      throw providerError(
        this.id,
        err instanceof OpenAI.APIError && typeof err.status === 'number' ? err.status : undefined,
      );
    }
    return (res.data ?? [])
      .map((d) => d.b64_json)
      .filter((b): b is string => typeof b === 'string' && b.length > 0)
      .map((b) => ({ bytes: Buffer.from(b, 'base64'), mimeType: 'image/png' }));
  }
}
