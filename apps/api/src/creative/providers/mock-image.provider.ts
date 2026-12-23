import { createHash } from 'node:crypto';
import type { ImageModelInfo } from '@amos/shared';
import type { GeneratedImage, ImageProvider, ImageRequest } from './image-provider.js';
import { encodePng } from '../../common/media/png.js';

const hex = (c: string): [number, number, number] => [
  parseInt(c.slice(1, 3), 16),
  parseInt(c.slice(3, 5), 16),
  parseInt(c.slice(5, 7), 16),
];

/**
 * Synthetic image provider: deterministic placeholder PNGs (brand colours + a pattern derived from
 * the prompt) at 1/8 of the requested size. No external service is called. Output is labelled as
 * mock everywhere it is shown (honesty rule).
 */
export class MockImageProvider implements ImageProvider {
  readonly id = 'mock';
  readonly mock = true;
  readonly requests: ImageRequest[] = [];
  failNext = false;

  models(): ImageModelInfo[] {
    return [{ id: 'mock-image', microsPerImage: 40_000 }];
  }

  generate(request: ImageRequest): Promise<GeneratedImage[]> {
    this.requests.push(structuredClone(request));
    if (this.failNext) {
      this.failNext = false;
      return Promise.reject(new Error('mock provider failure'));
    }
    const [w, h] = request.size.split('x').map((n) => Math.max(8, Math.round(Number(n) / 8)));
    const palette = request.palette.length ? request.palette : ['#1d4ed8', '#f4f6f9'];
    const images: GeneratedImage[] = [];
    for (let i = 0; i < request.count; i++) {
      const seed = createHash('sha256')
        .update(`${request.prompt}#${String(i)}`)
        .digest();
      const a = hex(palette[0] ?? '#1d4ed8');
      const b = hex(palette[1 % palette.length] ?? '#f4f6f9');
      const stripe = 4 + ((seed[0] ?? 0) % 12);
      const bytes = encodePng(w ?? 135, h ?? 135, (x, y) =>
        Math.floor((x + y + (seed[1] ?? 0)) / stripe) % 2 === 0 ? a : b,
      );
      images.push({ bytes, mimeType: 'image/png' });
    }
    return Promise.resolve(images);
  }
}
