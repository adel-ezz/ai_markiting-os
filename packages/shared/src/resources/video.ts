import { z } from 'zod';
import { ASPECTS } from '../video.js';
import { Permission } from '../roles.js';
import { longText, type ResourceKindDef } from './types.js';

const P = Permission;
const cue = z.object({ start: z.number(), end: z.number(), text: z.string().max(200) });

export const motionTemplateKind: ResourceKindDef = {
  kind: 'motion_template',
  read: P.COMPANY_READ,
  write: P.CONTENT_MANAGE,
  statuses: ['active', 'archived'],
  initialStatus: 'active',
  data: z.object({
    aspect: z.enum(ASPECTS).default('9:16'),
    durationSec: z.number().int().min(3).max(60).default(15),
    fps: z.number().int().min(12).max(60).default(24),
    fadeInSec: z.number().min(0).max(5).default(0.5),
    fadeOutSec: z.number().min(0).max(5).default(0.5),
    styleNotes: longText(2000),
  }),
  fields: [
    { key: 'aspect', type: 'select', options: ASPECTS },
    { key: 'durationSec', type: 'number' },
    { key: 'fps', type: 'number' },
    { key: 'fadeInSec', type: 'number' },
    { key: 'fadeOutSec', type: 'number' },
    { key: 'styleNotes', type: 'textarea' },
  ],
};

export const videoProjectKind: ResourceKindDef = {
  kind: 'video_project',
  managed: 'generated',
  read: P.COMPANY_READ,
  write: P.CONTENT_MANAGE,
  statuses: ['rendered', 'failed', 'archived'],
  initialStatus: 'rendered',
  data: z.object({
    prompt: longText(2000),
    aspect: z.enum(ASPECTS),
    durationSec: z.number().int().min(3).max(60),
    language: z.enum(['en', 'ar']).default('en'),
    script: longText(4000),
    subtitles: z.array(cue).max(120).default([]),
    motionTemplateId: z.string().max(64).default(''),
    videoAssetId: z.string().max(64).default(''),
    renderError: z.string().max(500).default(''),
    generatedBy: z
      .object({ provider: z.string(), model: z.string(), mock: z.boolean() })
      .nullable()
      .default(null),
  }),
  fields: [],
};

const qcCheck = z.object({
  code: z.string(),
  severity: z.enum(['error', 'warning']),
  passed: z.boolean(),
  detail: z.string().optional(),
});

/** Immutable QC record for one version of a creative (append-only by convention: no edits). */
export const qcReviewKind: ResourceKindDef = {
  kind: 'qc_review',
  managed: 'system',
  read: P.COMPANY_READ,
  write: P.CONTENT_APPROVE,
  statuses: ['passed', 'failed'],
  initialStatus: 'failed',
  data: z.object({
    creativeId: z.string().max(64),
    creativeVersion: z.number().int().min(1),
    automated: z.array(qcCheck).max(20),
    manual: z.record(z.string(), z.boolean()),
    notes: longText(2000),
    passed: z.boolean(),
  }),
  fields: [],
};
