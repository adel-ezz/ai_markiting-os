import { ErrorCode, type Aspect } from '@amos/shared';
import { AppException } from '../../common/errors/app.exception.js';
import { egressFetch, providerError, type FetchLike } from '../../ai/providers/egress.js';
import { GEMINI_HOSTS } from '../../ai/providers/gemini.provider.js';
import type { MediaCallContext } from '../../creative/providers/image-provider.js';
import type { VideoModelInfo, VideoOutput, VideoProvider, VideoRequest } from './video-provider.js';

const BASE = 'https://generativelanguage.googleapis.com/v1beta';
const ASPECTS: readonly Aspect[] = ['9:16', '16:9'];
const LENGTHS = [4, 6, 8] as const;
/** Downloaded video size limit (bytes); larger responses are refused. */
const MAX_VIDEO_BYTES = 200 * 1024 * 1024;

interface Operation {
  name?: unknown;
  done?: unknown;
  error?: unknown;
  response?: {
    generateVideoResponse?: { generatedSamples?: { video?: { uri?: unknown } }[] };
  };
}

/**
 * Google Veo video generation through the Gemini API (long-running operation):
 * POST models/{model}:predictLongRunning → poll the operation → download the sample video.
 * Customer-owned key sent only in the x-goog-api-key header; egress limited to Google API hosts
 * (the download URI must also be on an allowed host). Models and per-second prices from
 * VIDEO_MODELS_GEMINI. Supports 9:16 and 16:9, 4/6/8-second clips.
 * Contract-tested with a stub, NOT verified against the live API.
 */
export class GeminiVideoProvider implements VideoProvider {
  readonly id = 'gemini';
  readonly mock = false;
  readonly requiresCredential = true;
  private readonly fetchImpl: FetchLike;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(
    private readonly opts: {
      timeoutMs: number;
      /** Overall limit for a render job, polling included. */
      jobTimeoutMs: number;
      models: VideoModelInfo[];
      fetch?: FetchLike;
      sleep?: (ms: number) => Promise<void>;
      pollMs?: number;
    },
  ) {
    this.fetchImpl = egressFetch(GEMINI_HOSTS, opts.fetch);
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  models(): VideoModelInfo[] {
    return this.opts.models;
  }

  billedSeconds(durationSec: number): number {
    return LENGTHS.find((l) => l >= durationSec) ?? 8;
  }

  private async call(url: string, apiKey: string, init: RequestInit = {}): Promise<Response> {
    let res: Response;
    try {
      res = await this.fetchImpl(url, {
        ...init,
        headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
        signal: AbortSignal.timeout(this.opts.timeoutMs),
        redirect: 'error',
      });
    } catch {
      throw providerError(this.id, undefined);
    }
    if (!res.ok) throw providerError(this.id, res.status);
    return res;
  }

  async generate(request: VideoRequest, ctx: MediaCallContext = {}): Promise<VideoOutput> {
    const apiKey = ctx.apiKey;
    if (!apiKey) throw providerError(this.id, 401);
    if (!ASPECTS.includes(request.aspect))
      throw new AppException(
        ErrorCode.VALIDATION_FAILED,
        'The selected video provider supports only 9:16 and 16:9.',
      );
    const palette = request.palette.length
      ? `\nColour palette: ${request.palette.join(', ')}.`
      : '';
    const started = (await (
      await this.call(
        `${BASE}/models/${encodeURIComponent(request.model)}:predictLongRunning`,
        apiKey,
        {
          method: 'POST',
          body: JSON.stringify({
            instances: [{ prompt: `${request.prompt}${palette}` }],
            parameters: {
              aspectRatio: request.aspect,
              durationSeconds: this.billedSeconds(request.durationSec),
            },
          }),
        },
      )
    )
      .json()
      .catch(() => null)) as Operation | null;
    const name = started?.name;
    if (typeof name !== 'string' || !/^[A-Za-z0-9._/-]{1,300}$/.test(name))
      throw providerError(this.id, 502);
    let op: Operation | null = started;
    const deadline = Date.now() + this.opts.jobTimeoutMs;
    while (op?.done !== true) {
      if (Date.now() > deadline) throw providerError(this.id, 504);
      await this.sleep(this.opts.pollMs ?? 10_000);
      op = (await (
        await this.call(`${BASE}/${name}`, apiKey)
      )
        .json()
        .catch(() => null)) as Operation | null;
    }
    const uri = op.response?.generateVideoResponse?.generatedSamples?.[0]?.video?.uri;
    if (op.error || typeof uri !== 'string' || !uri.startsWith('https://'))
      throw providerError(this.id, 502);
    const res = await this.call(uri, apiKey);
    const declared = Number(res.headers.get('content-length') ?? 0);
    if (declared > MAX_VIDEO_BYTES) throw providerError(this.id, 413);
    const bytes = Buffer.from(await res.arrayBuffer());
    if (bytes.length > MAX_VIDEO_BYTES) throw providerError(this.id, 413);
    return { kind: 'video', bytes };
  }
}
