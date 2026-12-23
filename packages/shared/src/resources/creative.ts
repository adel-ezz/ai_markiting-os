import { z } from 'zod';
import { COPY_FORMATS, IMAGE_SIZES } from '../creative.js';
import { CHANNELS, OBJECTIVES } from '../objectives.js';
import { Permission } from '../roles.js';
import { hexColor, longText, text, type ResourceKindDef } from './types.js';

const P = Permission;
const brandResult = z
  .object({
    compliant: z.boolean(),
    score: z.number(),
    issues: z.array(
      z.object({
        code: z.string(),
        severity: z.enum(['error', 'warning']),
        term: z.string().optional(),
      }),
    ),
  })
  .nullable()
  .default(null);
const generatedBy = z
  .object({ provider: z.string(), model: z.string(), mock: z.boolean() })
  .nullable()
  .default(null);

/** Which configured providers creative features use. Swapping is configuration, not code. */
export const creativeSettingsKind: ResourceKindDef = {
  kind: 'creative_settings',
  read: P.COMPANY_READ,
  write: P.AI_SETTINGS,
  singleton: true,
  statuses: ['active'],
  initialStatus: 'active',
  data: z.object({
    imageProvider: z.string().trim().min(1).max(50).default('mock'),
    imageModel: z.string().trim().min(1).max(100).default('mock-image'),
    videoProvider: z.string().trim().min(1).max(50).default('mock'),
    videoModel: z.string().trim().min(1).max(100).default('mock-video'),
    /** Vault secret holding the company's own key for real image/video providers. */
    credentialSecretId: z.union([z.uuid(), z.literal('')]).default(''),
  }),
  fields: [
    { key: 'imageProvider', type: 'text' },
    { key: 'imageModel', type: 'text' },
    { key: 'videoProvider', type: 'text' },
    { key: 'videoModel', type: 'text' },
    { key: 'credentialSecretId', type: 'text' },
  ],
};

export const copySetKind: ResourceKindDef = {
  kind: 'copy_set',
  managed: 'generated',
  read: P.COMPANY_READ,
  write: P.CONTENT_MANAGE,
  statuses: ['draft', 'archived'],
  initialStatus: 'draft',
  data: z.object({
    channel: z.enum(CHANNELS),
    format: z.enum(COPY_FORMATS),
    objective: z.enum(OBJECTIVES).nullable().default(null),
    language: z.enum(['en', 'ar']).default('en'),
    brief: longText(4000),
    limit: z.number().int().min(1).max(10_000),
    variants: z
      .array(
        z.object({
          text: z.string().max(10_000),
          length: z.number().int(),
          withinLimit: z.boolean(),
          brand: brandResult,
        }),
      )
      .max(5)
      .default([]),
    generatedBy,
  }),
  fields: [],
};

export const designTemplateKind: ResourceKindDef = {
  kind: 'design_template',
  read: P.COMPANY_READ,
  write: P.CONTENT_MANAGE,
  statuses: ['active', 'archived'],
  initialStatus: 'active',
  data: z.object({
    size: z.enum(IMAGE_SIZES).default('1080x1080'),
    layout: z.enum(['image_top', 'image_full', 'text_only', 'split']).default('image_top'),
    background: hexColor.or(z.literal('')).default(''),
    textColor: hexColor.or(z.literal('')).default(''),
    headlineMax: z.number().int().min(5).max(200).default(40),
    styleNotes: longText(2000),
  }),
  fields: [
    { key: 'size', type: 'select', options: IMAGE_SIZES },
    { key: 'layout', type: 'select', options: ['image_top', 'image_full', 'text_only', 'split'] },
    { key: 'background', type: 'text' },
    { key: 'textColor', type: 'text' },
    { key: 'headlineMax', type: 'number' },
    { key: 'styleNotes', type: 'textarea' },
  ],
};

/**
 * A publishable unit: copy + optional image + template. Approval requires content:approve; the
 * Phase 06 QC gate adds checks before approval.
 */
export const creativeKind: ResourceKindDef = {
  kind: 'creative',
  read: P.COMPANY_READ,
  write: P.CONTENT_MANAGE,
  statuses: ['draft', 'in_review', 'approved', 'archived'],
  initialStatus: 'draft',
  transitions: {
    draft: ['in_review', 'archived'],
    in_review: ['draft', 'approved', 'archived'],
    approved: ['archived', 'draft'],
    archived: ['draft'],
  },
  transitionPermissions: { approved: P.CONTENT_APPROVE },
  data: z.object({
    channel: z.enum(CHANNELS),
    format: z.enum(COPY_FORMATS),
    text: z.string().trim().min(1).max(10_000),
    copySetId: z.string().max(64).default(''),
    variantIndex: z.number().int().min(0).max(4).default(0),
    imageAssetId: z.string().max(64).default(''),
    videoProjectId: z.string().max(64).default(''),
    templateId: z.string().max(64).default(''),
    brand: brandResult,
    notes: text(1000),
  }),
  fields: [
    { key: 'text', type: 'textarea' },
    { key: 'notes', type: 'text' },
  ],
};
