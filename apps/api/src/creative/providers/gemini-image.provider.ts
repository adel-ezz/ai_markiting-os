import type { ImageModelInfo, ImageSize } from '@amos/shared';
import { egressFetch, providerError, type FetchLike } from '../../ai/providers/egress.js';
import { GEMINI_HOSTS } from '../../ai/providers/gemini.provider.js';
import type {
  GeneratedImage,
  ImageProvider,
  ImageRequest,
  MediaCallContext,
} from './image-provider.js';

const ASPECT: Record<ImageSize, string> = {
  '1080x1080': '1:1',
  '1080x1350': '3:4',
  '1080x1920': '9:16',
  '1200x628': '16:9',
};

/**
 * Google Imagen through the Gemini API (`models/{model}:predict`, REST). Customer-owned key in the
 * `x-goog-api-key` header; egress limited to generativelanguage.googleapis.com; models and prices
 * from IMAGE_MODELS_GEMINI. Contract-tested with a stub, NOT verified against the live API.
 */
export class GeminiImageProvider implements ImageProvider {
  readonly id = 'gemini';
  readonly mock = false;
  readonly requiresCredential = true;
  private readonly fetchImpl: FetchLike;

  constructor(
    private readonly opts: { timeoutMs: number; models: ImageModelInfo[]; fetch?: FetchLike },
  ) {
    this.fetchImpl = egressFetch(GEMINI_HOSTS, opts.fetch);
  }

  models(): ImageModelInfo[] {
    return this.opts.models;
  }

  async generate(request: ImageRequest, ctx: MediaCallContext = {}): Promise<GeneratedImage[]> {
    if (!ctx.apiKey) throw providerError(this.id, 401);
    const palette = request.palette.length
      ? `\nColour palette: ${request.palette.join(', ')}.`
      : '';
    let res: Response;
    try {
      res = await this.fetchImpl(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(request.model)}:predict`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-goog-api-key': ctx.apiKey },
          body: JSON.stringify({
            instances: [{ prompt: `${request.prompt}${palette}` }],
            parameters: { sampleCount: request.count, aspectRatio: ASPECT[request.size] },
          }),
          signal: AbortSignal.timeout(this.opts.timeoutMs),
        },
      );
    } catch {
      throw providerError(this.id, undefined);
    }
    if (!res.ok) throw providerError(this.id, res.status);
    const body = (await res.json().catch(() => null)) as {
      predictions?: { bytesBase64Encoded?: unknown; mimeType?: unknown }[];
    } | null;
    const images = (body?.predictions ?? [])
      .filter((p) => typeof p.bytesBase64Encoded === 'string')
      .map((p) => ({
        bytes: Buffer.from(p.bytesBase64Encoded as string, 'base64'),
        mimeType: typeof p.mimeType === 'string' ? p.mimeType : 'image/png',
      }));
    // No images usually means the provider's safety filter removed them: report, never fake.
    if (!images.length) throw providerError(this.id, 502);
    return images;
  }
}
