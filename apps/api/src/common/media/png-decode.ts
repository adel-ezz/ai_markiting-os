import { inflateSync } from 'node:zlib';

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
/** Decoding is skipped above this pixel count (decompression-bomb guard). */
const MAX_PIXELS = 25_000_000;

export interface DecodedImage {
  width: number;
  height: number;
  /** RGB triplets, row-major. */
  rgb: Uint8Array;
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

/**
 * Minimal PNG decoder for QC colour analysis (no dependency): 8-bit, non-interlaced, colour types
 * 0 (grey), 2 (RGB), 4 (grey+alpha) and 6 (RGBA). Returns null for anything else, so callers
 * skip the check rather than fail. Input is untrusted: sizes are bounded and errors are contained.
 */
export function decodePng(buf: Buffer): DecodedImage | null {
  try {
    if (buf.length < 33 || !buf.subarray(0, 8).equals(SIGNATURE)) return null;
    let off = 8;
    let width = 0;
    let height = 0;
    let colorType = -1;
    const idat: Buffer[] = [];
    while (off + 8 <= buf.length) {
      const len = buf.readUInt32BE(off);
      const type = buf.toString('ascii', off + 4, off + 8);
      const data = buf.subarray(off + 8, off + 8 + len);
      if (data.length !== len) return null;
      if (type === 'IHDR') {
        width = data.readUInt32BE(0);
        height = data.readUInt32BE(4);
        const depth = data[8];
        colorType = data[9] ?? -1;
        if (depth !== 8 || data[12] !== 0) return null; // 8-bit, non-interlaced only
      } else if (type === 'IDAT') idat.push(data);
      else if (type === 'IEND') break;
      off += 12 + len;
    }
    const channels = { 0: 1, 2: 3, 4: 2, 6: 4 }[colorType as 0 | 2 | 4 | 6];
    if (!channels || !width || !height || width * height > MAX_PIXELS) return null;
    const stride = width * channels;
    const raw = inflateSync(Buffer.concat(idat), { maxOutputLength: (stride + 1) * height });
    if (raw.length < (stride + 1) * height) return null;
    const cur = new Uint8Array(stride);
    let prev = new Uint8Array(stride);
    const rgb = new Uint8Array(width * height * 3);
    for (let y = 0; y < height; y++) {
      const filter = raw[y * (stride + 1)];
      const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
      for (let i = 0; i < stride; i++) {
        const x = line[i] ?? 0;
        const a = i >= channels ? (cur[i - channels] ?? 0) : 0;
        const b = prev[i] ?? 0;
        const c = i >= channels ? (prev[i - channels] ?? 0) : 0;
        let v: number;
        switch (filter) {
          case 0:
            v = x;
            break;
          case 1:
            v = x + a;
            break;
          case 2:
            v = x + b;
            break;
          case 3:
            v = x + ((a + b) >> 1);
            break;
          case 4:
            v = x + paeth(a, b, c);
            break;
          default:
            return null;
        }
        cur[i] = v & 0xff;
      }
      for (let px = 0; px < width; px++) {
        const s = px * channels;
        const d = (y * width + px) * 3;
        const grey = channels <= 2;
        rgb[d] = cur[s] ?? 0;
        rgb[d + 1] = grey ? (cur[s] ?? 0) : (cur[s + 1] ?? 0);
        rgb[d + 2] = grey ? (cur[s] ?? 0) : (cur[s + 2] ?? 0);
      }
      prev = Uint8Array.from(cur);
    }
    return { width, height, rgb };
  } catch {
    return null;
  }
}

const hexToRgb = (hex: string): [number, number, number] => [
  parseInt(hex.slice(1, 3), 16),
  parseInt(hex.slice(3, 5), 16),
  parseInt(hex.slice(5, 7), 16),
];

/**
 * Share of sampled pixels whose colour is close (Euclidean RGB distance <= tolerance) to one of
 * the brand colours. A heuristic signal for reviewers, not a pass/fail design judgement.
 */
export function paletteMatch(
  img: DecodedImage,
  brandHex: readonly string[],
  tolerance = 60,
): { share: number; sampled: number } {
  const palette = brandHex.map(hexToRgb);
  const total = img.width * img.height;
  const step = Math.max(1, Math.floor(total / 20_000));
  let sampled = 0;
  let hits = 0;
  const t2 = tolerance * tolerance;
  for (let p = 0; p < total; p += step) {
    const r = img.rgb[p * 3] ?? 0;
    const g = img.rgb[p * 3 + 1] ?? 0;
    const b = img.rgb[p * 3 + 2] ?? 0;
    sampled++;
    if (palette.some(([pr, pg, pb]) => (r - pr) ** 2 + (g - pg) ** 2 + (b - pb) ** 2 <= t2)) hits++;
  }
  return { share: sampled ? hits / sampled : 0, sampled };
}
