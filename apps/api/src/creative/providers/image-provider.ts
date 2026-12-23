import type { ImageModelInfo, ImageSize } from '@amos/shared';

export interface ImageRequest {
  model: string;
  prompt: string;
  size: ImageSize;
  count: number;
  /** Brand palette hints (#RRGGBB); providers may ignore them. */
  palette: string[];
}

export interface GeneratedImage {
  bytes: Buffer;
  /** Provider-declared type; the asset pipeline re-sniffs the bytes and never trusts this. */
  mimeType: string;
}

/**
 * Provider-neutral image generation contract (ADR-0015). Real adapters (customer-owned keys,
 * officially supported APIs) are registered in ImageProviderRegistry; selection is per-company
 * configuration (`creative_settings`), so swapping providers needs no code change.
 */
export interface ImageProvider {
  readonly id: string;
  readonly mock: boolean;
  /** True when the provider needs the company's own API key (creative settings credential). */
  readonly requiresCredential?: boolean;
  models(): ImageModelInfo[];
  generate(request: ImageRequest, ctx?: MediaCallContext): Promise<GeneratedImage[]>;
}

/** Per-call context: the customer key, decrypted for this call only and never stored. */
export interface MediaCallContext {
  apiKey?: string;
}
