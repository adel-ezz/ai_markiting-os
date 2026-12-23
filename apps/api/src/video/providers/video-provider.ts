import type { Aspect } from '@amos/shared';
import type { MediaCallContext } from '../../creative/providers/image-provider.js';

export interface VideoModelInfo {
  id: string;
  microsPerSecond: number;
}

export interface VideoRequest {
  model: string;
  prompt: string;
  aspect: Aspect;
  durationSec: number;
  palette: string[];
}

/**
 * A provider returns either a finished video (re-sniffed and scanned before storage) or storyboard
 * frames that the local FFmpeg pipeline renders (ADR-0016).
 */
export type VideoOutput =
  | { kind: 'video'; bytes: Buffer }
  | { kind: 'frames'; frames: Buffer[]; width: number; height: number };

export interface VideoProvider {
  readonly id: string;
  readonly mock: boolean;
  readonly requiresCredential?: boolean;
  models(): VideoModelInfo[];
  /** Duration the provider will actually produce (and bill) for a requested length. */
  billedSeconds?(durationSec: number): number;
  generate(request: VideoRequest, ctx?: MediaCallContext): Promise<VideoOutput>;
}
