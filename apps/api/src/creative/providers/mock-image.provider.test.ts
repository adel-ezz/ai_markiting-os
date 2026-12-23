import { inflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { sniffFileType } from '../../assets/file-sniffer.js';
import { MockImageProvider } from './mock-image.provider.js';

describe('MockImageProvider', () => {
  it('produces valid, deterministic PNGs at 1/8 scale in brand colours', async () => {
    const p = new MockImageProvider();
    const req = {
      model: 'mock-image',
      prompt: 'mug',
      size: '1200x628' as const,
      count: 2,
      palette: ['#ff0000', '#00ff00'],
    };
    const [a, b] = await p.generate(req);
    const [again] = await p.generate(req);
    expect(a && sniffFileType(a.bytes)?.mime).toBe('image/png');
    expect(a?.bytes.equals(again?.bytes ?? Buffer.alloc(0))).toBe(true);
    expect(a?.bytes.equals(b?.bytes ?? Buffer.alloc(0))).toBe(false);
    const png = a?.bytes ?? Buffer.alloc(0);
    expect(png.readUInt32BE(16)).toBe(150);
    expect(png.readUInt32BE(20)).toBe(79);
    const idatLen = png.readUInt32BE(33);
    const raw = inflateSync(png.subarray(41, 41 + idatLen));
    expect(raw.length).toBe((150 * 3 + 1) * 79);
    const first = [raw[1], raw[2], raw[3]];
    expect([
      [255, 0, 0],
      [0, 255, 0],
    ]).toContainEqual(first);
  });
});
