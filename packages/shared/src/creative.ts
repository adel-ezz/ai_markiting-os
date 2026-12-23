import { z } from 'zod';
import { CHANNELS, OBJECTIVES, type Channel } from './objectives.js';

/** Copy formats the generator can produce. */
export const COPY_FORMATS = [
  'headline',
  'primary_text',
  'caption',
  'description',
  'cta',
  'video_script',
] as const;
export type CopyFormat = (typeof COPY_FORMATS)[number];

const DEFAULT_LIMITS: Record<CopyFormat, number> = {
  headline: 40,
  primary_text: 125,
  caption: 2200,
  description: 90,
  cta: 25,
  video_script: 1500,
};

/**
 * Recommended maximum characters per channel and format (platform guidance; conservative values so
 * text is not truncated in placements). Values not listed use DEFAULT_LIMITS.
 */
const CHANNEL_LIMITS: Partial<Record<Channel, Partial<Record<CopyFormat, number>>>> = {
  meta: { headline: 40, primary_text: 125, description: 30 },
  instagram: { caption: 2200, headline: 40 },
  tiktok: { caption: 150, primary_text: 100, headline: 40 },
  snapchat: { headline: 34, primary_text: 34, caption: 250 },
  google: { headline: 30, description: 90, primary_text: 90 },
  youtube: { headline: 100, description: 5000, caption: 5000 },
};

export function copyLimit(channel: Channel, format: CopyFormat): number {
  return CHANNEL_LIMITS[channel]?.[format] ?? DEFAULT_LIMITS[format];
}

export const copyGenerateSchema = z.strictObject({
  name: z.string().trim().min(2).max(200),
  channel: z.enum(CHANNELS),
  format: z.enum(COPY_FORMATS),
  objective: z.enum(OBJECTIVES).optional(),
  brief: z.string().trim().min(10).max(4000),
  language: z.enum(['en', 'ar']).default('en'),
  variants: z.number().int().min(1).max(5).default(3),
  productIds: z.array(z.uuid()).max(5).default([]),
  audienceIds: z.array(z.uuid()).max(5).default([]),
});
export type CopyGenerateRequest = z.infer<typeof copyGenerateSchema>;

export const IMAGE_SIZES = ['1080x1080', '1080x1350', '1080x1920', '1200x628'] as const;
export type ImageSize = (typeof IMAGE_SIZES)[number];

export const imageGenerateSchema = z.strictObject({
  prompt: z.string().trim().min(3).max(2000),
  size: z.enum(IMAGE_SIZES).default('1080x1080'),
  count: z.number().int().min(1).max(4).default(1),
  templateId: z.uuid().optional(),
});
export type ImageGenerateRequest = z.infer<typeof imageGenerateSchema>;

export const composeCreativeSchema = z.strictObject({
  name: z.string().trim().min(2).max(200),
  copySetId: z.uuid(),
  variantIndex: z.number().int().min(0).max(4),
  imageAssetId: z.uuid().optional(),
  videoProjectId: z.uuid().optional(),
  templateId: z.uuid().optional(),
});
export type ComposeCreativeRequest = z.infer<typeof composeCreativeSchema>;

export interface ImageModelInfo {
  id: string;
  microsPerImage: number;
}
export interface ImageProviderInfo {
  id: string;
  mock: boolean;
  /** Needs the company's own API key (creative settings → credential). */
  requiresCredential: boolean;
  models: ImageModelInfo[];
}
