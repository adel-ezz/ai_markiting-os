import { describe, expect, it } from 'vitest';
import { cosine, HashingEmbedder, normalizeForEmbedding, rrf } from './embedder.js';
import { decodePng, paletteMatch } from '../common/media/png-decode.js';
import { encodePng } from '../common/media/png.js';

describe('local embedder', () => {
  const e = new HashingEmbedder();
  it('is deterministic and L2-normalised', () => {
    const a = e.embed('Retargeting campaign for winter boots');
    expect(a).toEqual(e.embed('Retargeting campaign for winter boots'));
    expect(Math.abs(a.reduce((s, v) => s + v * v, 0) - 1)).toBeLessThan(1e-3);
    expect(e.embed('')).toEqual(new Array(e.dims).fill(0));
  });
  it('ranks morphological variants above unrelated text', () => {
    const q = e.embed('retargeting campaigns');
    const near = cosine(q, e.embed('Our retarget campaign doubled conversions'));
    const far = cosine(q, e.embed('Office opening hours and parking'));
    expect(near).toBeGreaterThan(far);
  });
  it('folds Arabic spelling variants', () => {
    expect(normalizeForEmbedding('إعلان مُمَوَّل')).toBe(normalizeForEmbedding('اعلان ممول'));
    const q = e.embed('الإعلانات');
    expect(cosine(q, e.embed('اعلانات الشركة'))).toBeGreaterThan(cosine(q, e.embed('ساعات العمل')));
  });
  it('fuses ranked lists with reciprocal-rank fusion', () => {
    const scores = rrf([
      ['a', 'b'],
      ['b', 'c'],
    ]);
    expect([...scores.entries()].sort((x, y) => y[1] - x[1])[0]?.[0]).toBe('b');
  });
});

describe('PNG decoder and palette match', () => {
  it('round-trips the encoder output and measures brand-colour share', () => {
    const buf = encodePng(10, 10, (x) => (x < 5 ? [255, 0, 0] : [0, 0, 255]));
    const img = decodePng(buf);
    if (!img) throw new Error('decode failed');
    expect(img).toMatchObject({ width: 10, height: 10 });
    expect(paletteMatch(img, ['#FF0000']).share).toBeCloseTo(0.5, 1);
    expect(paletteMatch(img, ['#00FF00']).share).toBe(0);
  });
  it('returns null for non-PNG or truncated input', () => {
    expect(decodePng(Buffer.from('not a png'))).toBeNull();
    const buf = encodePng(4, 4, () => [1, 2, 3]);
    expect(decodePng(buf.subarray(0, buf.length - 20))).toBeNull();
  });
});
