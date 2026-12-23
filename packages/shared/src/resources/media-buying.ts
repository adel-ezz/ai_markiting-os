import { z } from 'zod';
import { Permission as P } from '../roles.js';
import { DEFAULT_MEDIA_BUYING_TARGETS as D } from '../media-buying.js';
import { operationsSettingsSchema } from '../operations.js';
import type { ResourceKindDef } from './types.js';

const money = z.number().positive().max(1e7).nullable().default(null);

/** Company KPI targets and guard-rails for media-buying analysis (Phase 17, ADR-0030). */
export const mediaBuyingTargetsKind: ResourceKindDef = {
  kind: 'media_buying_targets',
  singleton: true,
  read: P.CAMPAIGNS_READ,
  write: P.OPTIMIZATION_MANAGE,
  statuses: ['active'],
  initialStatus: 'active',
  data: z.object({
    targetCpl: money,
    targetCpa: money,
    targetCpi: money,
    targetRoas: z.number().positive().max(1000).nullable().default(null),
    minCtr: z.number().min(0).max(100).nullable().default(null),
    maxFrequency: z.number().min(1).max(50).default(D.maxFrequency),
    fatigueCtrDropPct: z.number().int().min(5).max(90).default(D.fatigueCtrDropPct),
    minConversions: z.number().int().min(1).max(10_000).default(D.minConversions),
    minSpend: z.number().min(0).max(1e9).default(D.minSpend),
    maxShiftPct: z.number().int().min(5).max(50).default(D.maxShiftPct),
  }),
  fields: [
    { key: 'targetCpl', type: 'number' },
    { key: 'targetCpa', type: 'number' },
    { key: 'targetCpi', type: 'number' },
    { key: 'targetRoas', type: 'number' },
    { key: 'minCtr', type: 'number' },
    { key: 'maxFrequency', type: 'number' },
    { key: 'fatigueCtrDropPct', type: 'number' },
    { key: 'minConversions', type: 'number' },
    { key: 'minSpend', type: 'number' },
    { key: 'maxShiftPct', type: 'number' },
  ],
};

/** Monitoring thresholds for autonomous operations (Phase 22, ADR-0035). */
export const operationsSettingsKind: ResourceKindDef = {
  kind: 'operations_settings',
  singleton: true,
  read: P.CAMPAIGNS_READ,
  write: P.OPTIMIZATION_MANAGE,
  statuses: ['active'],
  initialStatus: 'active',
  data: operationsSettingsSchema,
  fields: [
    { key: 'monitoringEnabled', type: 'boolean' },
    { key: 'spendSpikeMultiple', type: 'number' },
    { key: 'costSpikePct', type: 'number' },
    { key: 'ctrDropPct', type: 'number' },
    { key: 'deteriorationPct', type: 'number' },
    { key: 'adFatigueCtrDropPct', type: 'number' },
    { key: 'minImpressions', type: 'number' },
    { key: 'minSpend', type: 'number' },
  ],
};
