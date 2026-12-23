import { createHash } from 'node:crypto';

/**
 * Embedding model used for knowledge retrieval (ADR-0029). The default is a local, deterministic
 * feature-hashing embedder: it runs in-process (no network egress, no cost, no tenant data leaves
 * the server) and gives fuzzy, morphology-tolerant matching in English and Arabic. It is NOT a
 * neural language model: it captures shared word fragments, not meaning. A neural embedding
 * provider can be added behind this interface once per-company credentials and metering are
 * wired for embeddings.
 */
export interface Embedder {
  readonly model: string;
  readonly dims: number;
  embed(text: string): number[];
}

const DIMS = 256;

/** Folds Arabic letter variants and diacritics so spelling variants share features. */
export function normalizeForEmbedding(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[ً-ْـ]/g, '') // tashkeel + tatweel
    .replace(/[آأإ]/g, 'ا') // alef variants -> alef
    .replace(/ى/g, 'ي') // alef maqsura -> yeh
    .replace(/ة/g, 'ه'); // teh marbuta -> heh
}

/** Very common EN/AR function words carry no topic signal and only add noise. */
const STOPWORDS = new Set(
  (
    'a an the and or but if of to in on at by for with from as is are was were be been being it its ' +
    'this that these those our we us you your they them their he she his her i me my what which who ' +
    'how why when where should would could can do does did so not no yes about into over than then ' +
    'في من على الى إلى عن مع هذا هذه ذلك التي الذي ما ماذا كيف هل او أو و ثم لا نحن انا أنا هو هي'
  )
    .split(' ')
    .map((w) => normalizeForEmbedding(w)),
);

function bucket(feature: string): { index: number; sign: number } {
  const h = createHash('sha1').update(feature).digest();
  return { index: h.readUInt32BE(0) % DIMS, sign: (h[4] ?? 0) & 1 ? 1 : -1 };
}

export class HashingEmbedder implements Embedder {
  readonly model = 'local-hash-v1';
  readonly dims = DIMS;

  embed(text: string): number[] {
    const vec = new Array<number>(DIMS).fill(0);
    const words = normalizeForEmbedding(text).match(/[\p{L}\p{N}]+/gu) ?? [];
    for (const word of words.slice(0, 2_000)) {
      if (STOPWORDS.has(word)) continue;
      const add = (feature: string, weight: number) => {
        const { index, sign } = bucket(feature);
        vec[index] = (vec[index] ?? 0) + sign * weight;
      };
      add(`w:${word}`, 1);
      const padded = `<${word}>`;
      for (let i = 0; i + 3 <= padded.length; i++) add(`t:${padded.slice(i, i + 3)}`, 0.5);
    }
    const norm = Math.sqrt(vec.reduce((s, v) => s + v * v, 0));
    return norm ? vec.map((v) => Math.round((v / norm) * 1e5) / 1e5) : vec;
  }
}

export function cosine(a: readonly number[], b: readonly number[]): number {
  if (a.length !== b.length) return 0;
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += (a[i] ?? 0) * (b[i] ?? 0);
  return dot; // both vectors are L2-normalised
}

/** Reciprocal-rank fusion of several ranked id lists (k = 60, the usual constant). */
export function rrf(lists: readonly string[][], k = 60): Map<string, number> {
  const scores = new Map<string, number>();
  for (const list of lists)
    list.forEach((id, rank) => scores.set(id, (scores.get(id) ?? 0) + 1 / (k + rank + 1)));
  return scores;
}
