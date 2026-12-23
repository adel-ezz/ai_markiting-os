import { createHash } from 'node:crypto';
import { ASPECT_SIZES } from '@amos/shared';
import { encodePng } from '../../common/media/png.js';
import type { VideoModelInfo, VideoOutput, VideoProvider, VideoRequest } from './video-provider.js';

const rgb = (c: string): [number, number, number] => [
  parseInt(c.slice(1, 3), 16),
  parseInt(c.slice(3, 5), 16),
  parseInt(c.slice(5, 7), 16),
];
const even = (n: number) => Math.max(16, Math.round(n / 2) * 2);

/**
 * Synthetic video provider: one storyboard frame per 3 seconds at 1/4 resolution, in brand colours
 * with a pattern derived from the prompt. No external service is called; output is labelled mock.
 */
export class MockVideoProvider implements VideoProvider {
  readonly id = 'mock';
  readonly mock = true;
  readonly requests: VideoRequest[] = [];
  failNext = false;

  models(): VideoModelInfo[] {
    return [{ id: 'mock-video', microsPerSecond: 5_000 }];
  }

  generate(request: VideoRequest): Promise<VideoOutput> {
    this.requests.push(structuredClone(request));
    if (this.failNext) {
      this.failNext = false;
      return Promise.reject(new Error('mock provider failure'));
    }
    const size = ASPECT_SIZES[request.aspect];
    const width = even(size.width / 4);
    const height = even(size.height / 4);
    const palette = request.palette.length >= 2 ? request.palette : ['#1d4ed8', '#f4f6f9'];
    const count = Math.max(1, Math.ceil(request.durationSec / 3));
    const frames: Buffer[] = [];
    for (let i = 0; i < count; i++) {
      const seed = createHash('sha256')
        .update(`${request.prompt}#${String(i)}`)
        .digest();
      const a = rgb(palette[i % palette.length] ?? '#1d4ed8');
      const b = rgb(palette[(i + 1) % palette.length] ?? '#f4f6f9');
      const band = 8 + ((seed[0] ?? 0) % 24);
      frames.push(encodePng(width, height, (x, y) => (Math.floor((x * 2 + y) / band) % 2 ? a : b)));
    }
    return Promise.resolve({ kind: 'frames', frames, width, height });
  }
}
