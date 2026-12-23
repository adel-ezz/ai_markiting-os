import { z } from 'zod';
import { Permission as P } from '../roles.js';
import { OBJECTIVES } from '../objectives.js';
import { AD_PLATFORMS } from '../ads.js';
import { longText, tags, text, type ResourceKindDef } from './types.js';

/**
 * Founder expertise (Phase 16, ADR-0029): media-buying know-how written down as structured notes
 * (situation → signals → action → rationale). Notes are company-scoped knowledge that the AI
 * advisor retrieves and cites; they never execute anything themselves. A note can point to the
 * playbook rule that encodes it, so the explanation and the automated rule stay linked.
 */
export const expertiseNoteKind: ResourceKindDef = {
  kind: 'expertise_note',
  read: P.ANALYTICS_READ,
  write: P.OPTIMIZATION_MANAGE,
  statuses: ['draft', 'active', 'archived'],
  initialStatus: 'active',
  data: z.object({
    situation: longText(2000),
    signals: tags(20),
    action: longText(2000),
    rationale: longText(4000),
    objectives: z.array(z.enum(OBJECTIVES)).max(OBJECTIVES.length).default([]),
    platforms: z.array(z.enum(AD_PLATFORMS)).max(AD_PLATFORMS.length).default([]),
    confidence: z.enum(['low', 'medium', 'high']).default('medium'),
    playbookRuleId: text(64),
  }),
  fields: [
    { key: 'situation', type: 'textarea', required: true },
    { key: 'signals', type: 'tags' },
    { key: 'action', type: 'textarea', required: true },
    { key: 'rationale', type: 'textarea' },
    { key: 'objectives', type: 'tags' },
    { key: 'platforms', type: 'tags' },
    { key: 'confidence', type: 'select', options: ['low', 'medium', 'high'] },
    { key: 'playbookRuleId', type: 'text' },
  ],
};
