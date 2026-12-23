import type { ResourceKindDef } from './types.js';
import { audienceKind, brandKitKind, companyProfileKind, productKind } from './workspace.js';
import {
  campaignPlanKind,
  competitorKind,
  researchReportKind,
  researchSettingsKind,
  strategyKind,
} from './research.js';
import { motionTemplateKind, qcReviewKind, videoProjectKind } from './video.js';
import { expertiseNoteKind } from './expertise.js';
import { mediaBuyingTargetsKind, operationsSettingsKind } from './media-buying.js';
import { copySetKind, creativeKind, creativeSettingsKind, designTemplateKind } from './creative.js';

export * from './types.js';
export * from './workspace.js';
export * from './research.js';
export * from './creative.js';
export * from './video.js';
export * from './expertise.js';
export * from './media-buying.js';

/** Every resource kind the API accepts. Phases add their kinds here (one registry, ADR-0012). */
export const RESOURCE_KINDS: Readonly<Record<string, ResourceKindDef>> = Object.fromEntries(
  [
    companyProfileKind,
    brandKitKind,
    productKind,
    audienceKind,
    researchSettingsKind,
    competitorKind,
    researchReportKind,
    strategyKind,
    campaignPlanKind,
    creativeSettingsKind,
    copySetKind,
    designTemplateKind,
    creativeKind,
    motionTemplateKind,
    videoProjectKind,
    qcReviewKind,
    expertiseNoteKind,
    mediaBuyingTargetsKind,
    operationsSettingsKind,
  ].map((k) => [k.kind, k]),
);

export function getResourceKind(kind: string): ResourceKindDef | undefined {
  return Object.prototype.hasOwnProperty.call(RESOURCE_KINDS, kind)
    ? RESOURCE_KINDS[kind]
    : undefined;
}
