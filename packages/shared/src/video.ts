import { z } from 'zod';
import type { Channel } from './objectives.js';

export const ASPECTS = ['9:16', '1:1', '4:5', '16:9'] as const;
export type Aspect = (typeof ASPECTS)[number];

/** Output frame size per aspect ratio (full HD class). */
export const ASPECT_SIZES: Record<Aspect, { width: number; height: number }> = {
  '9:16': { width: 1080, height: 1920 },
  '1:1': { width: 1080, height: 1080 },
  '4:5': { width: 1080, height: 1350 },
  '16:9': { width: 1920, height: 1080 },
};

/** Placement aspect ratios each channel's main video placements accept. */
export const CHANNEL_ASPECTS: Record<Channel, readonly Aspect[]> = {
  meta: ['1:1', '4:5', '9:16', '16:9'],
  instagram: ['9:16', '4:5', '1:1'],
  tiktok: ['9:16'],
  snapchat: ['9:16'],
  google: ['16:9', '1:1', '9:16'],
  youtube: ['16:9', '9:16'],
};

export const videoGenerateSchema = z.strictObject({
  name: z.string().trim().min(2).max(200),
  prompt: z.string().trim().min(3).max(2000),
  aspect: z.enum(ASPECTS).default('9:16'),
  durationSec: z.number().int().min(3).max(60).default(15),
  script: z.string().trim().max(4000).default(''),
  language: z.enum(['en', 'ar']).default('en'),
  motionTemplateId: z.uuid().optional(),
});
export type VideoGenerateRequest = z.infer<typeof videoGenerateSchema>;

export interface SubtitleCue {
  start: number;
  end: number;
  text: string;
}

const MAX_LINE = 42;

/** Splits text into caption chunks of at most two lines of 42 characters (broadcast guidance). */
function chunks(script: string): string[] {
  const words = script.replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  const out: string[] = [];
  let lines: string[] = [];
  let line = '';
  for (const w of words) {
    const word = w.length > MAX_LINE ? w.slice(0, MAX_LINE) : w;
    if ((line ? line.length + 1 : 0) + word.length <= MAX_LINE) {
      line = line ? `${line} ${word}` : word;
      continue;
    }
    lines.push(line);
    line = word;
    if (lines.length === 2) {
      out.push(lines.join('\n'));
      lines = [];
    }
  }
  if (line) lines.push(line);
  if (lines.length) out.push(lines.join('\n'));
  return out;
}

/**
 * Builds subtitle cues spread over the video duration, weighted by text length, with a minimum
 * display time of 1 s per cue. Cues never overlap and never exceed the duration.
 */
export function buildSubtitles(script: string, durationSec: number): SubtitleCue[] {
  const parts = chunks(script);
  if (!parts.length || durationSec <= 0) return [];
  const usable = parts.slice(0, Math.max(1, Math.floor(durationSec)));
  const total = usable.reduce((a, p) => a + p.length, 0);
  const cues: SubtitleCue[] = [];
  let t = 0;
  for (const [i, text] of usable.entries()) {
    const remaining = usable.length - i - 1;
    const share = (durationSec * text.length) / total;
    const end =
      i === usable.length - 1
        ? durationSec
        : Math.min(durationSec - remaining, t + Math.max(1, share));
    cues.push({ start: round(t), end: round(end), text });
    t = end;
  }
  return cues;
}

const round = (n: number) => Math.round(n * 1000) / 1000;
function stamp(sec: number, sep: '.' | ','): string {
  const ms = Math.round(sec * 1000);
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  const s = Math.floor((ms % 60_000) / 1000);
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${p(h)}:${p(m)}:${p(s)}${sep}${p(ms % 1000, 3)}`;
}
/** WebVTT never contains markup from the script: '<' and '&' are escaped. */
const vttText = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/-->/g, '—>');

export function toWebVtt(cues: SubtitleCue[]): string {
  return [
    'WEBVTT',
    '',
    ...cues.flatMap((c, i) => [
      String(i + 1),
      `${stamp(c.start, '.')} --> ${stamp(c.end, '.')}`,
      vttText(c.text),
      '',
    ]),
  ].join('\n');
}

export function toSrt(cues: SubtitleCue[]): string {
  return cues
    .map(
      (c, i) =>
        `${String(i + 1)}\n${stamp(c.start, ',')} --> ${stamp(c.end, ',')}\n${c.text.replace(/-->/g, '—>')}\n`,
    )
    .join('\n');
}

/** Manual items a human reviewer must confirm before a creative can be approved. */
export const QC_MANUAL_ITEMS = [
  'rightsCleared',
  'claimsVerified',
  'previewedOnPlacement',
  'targetingAppropriate',
] as const;
export type QcManualItem = (typeof QC_MANUAL_ITEMS)[number];

export const qcReviewSchema = z.strictObject({
  manual: z.strictObject(
    Object.fromEntries(QC_MANUAL_ITEMS.map((k) => [k, z.boolean()])) as Record<
      QcManualItem,
      z.ZodBoolean
    >,
  ),
  notes: z.string().trim().max(2000).default(''),
});
export type QcReviewRequest = z.infer<typeof qcReviewSchema>;

export interface QcCheck {
  code:
    | 'brand_compliant'
    | 'within_length'
    | 'media_present'
    | 'media_scanned'
    | 'subtitles_present'
    | 'aspect_fits_channel'
    | 'brand_palette'
    | 'mock_content';
  severity: 'error' | 'warning';
  passed: boolean;
  detail?: string;
}
