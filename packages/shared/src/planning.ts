import { z } from 'zod';
import {
  CHANNELS,
  KPIS,
  OBJECTIVE_PROFILES,
  OBJECTIVES,
  type Channel,
  type KpiId,
  type Objective,
} from './objectives.js';

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');

export const researchFetchSchema = z.strictObject({
  url: z.url({ protocol: /^https$/ }).max(2048),
  saveToKnowledge: z.boolean().default(true),
});
export type ResearchFetchRequest = z.infer<typeof researchFetchSchema>;

export const researchGenerateSchema = z.strictObject({
  type: z.enum(['competitor', 'audience', 'trend', 'market']),
  subject: z.string().trim().min(2).max(300),
  urls: z
    .array(z.url({ protocol: /^https$/ }).max(2048))
    .max(5)
    .default([]),
  competitorIds: z.array(z.uuid()).max(10).default([]),
  useKnowledge: z.boolean().default(true),
});
export type ResearchGenerateRequest = z.infer<typeof researchGenerateSchema>;

export const planGenerateSchema = z
  .strictObject({
    name: z.string().trim().min(2).max(200),
    objective: z.enum(OBJECTIVES),
    budget: z.number().min(0).max(1e9),
    currency: z
      .string()
      .regex(/^[A-Z]{3}$/)
      .default('USD'),
    startDate: isoDate,
    endDate: isoDate,
    channels: z.array(z.enum(CHANNELS)).max(6).default([]),
    audiences: z.array(z.string().trim().min(1).max(100)).max(20).default([]),
    products: z.array(z.string().trim().min(1).max(100)).max(20).default([]),
    targets: z.record(z.string(), z.number().min(0).max(1e12)).default({}),
    strategyId: z.uuid().optional(),
    withRationale: z.boolean().default(true),
  })
  .refine((v) => v.endDate >= v.startDate, {
    error: 'endDate must be on or after startDate',
    path: ['endDate'],
  })
  .refine((v) => daysBetween(v.startDate, v.endDate) <= 366, {
    error: 'A plan may span at most one year',
    path: ['endDate'],
  });
export type PlanGenerateRequest = z.infer<typeof planGenerateSchema>;

export interface PlanSkeleton {
  objective: Objective;
  budget: number;
  currency: string;
  startDate: string;
  endDate: string;
  channels: Channel[];
  audiences: string[];
  products: string[];
  kpis: { id: KpiId; tier: 'primary' | 'secondary'; target: number | null }[];
  budgetSplit: { channel: Channel; share: number; amount: number }[];
  timeline: { phase: string; start: string; end: string }[];
}

const DAY = 86_400_000;
function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY);
}
function addDays(d: string, n: number): string {
  return new Date(Date.parse(`${d}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
}

/** Thrown for targets that are unknown or misleading for the objective. */
export class PlanInputError extends Error {
  constructor(
    readonly path: string,
    message: string,
  ) {
    super(message);
  }
}

/**
 * Deterministic, objective-aware plan skeleton. KPIs come from the objective profile only, so a
 * plan can never be judged by a KPI that is misleading for its objective (e.g. CPL for awareness).
 */
export function buildPlanSkeleton(input: PlanGenerateRequest): PlanSkeleton {
  const profile = OBJECTIVE_PROFILES[input.objective];
  const allowed = new Set<string>([...profile.primary, ...profile.secondary]);
  for (const key of Object.keys(input.targets)) {
    if (!(key in KPIS)) throw new PlanInputError(`targets.${key}`, `Unknown KPI "${key}".`);
    if (!allowed.has(key))
      throw new PlanInputError(
        `targets.${key}`,
        `KPI "${key}" is not a valid measure for the "${input.objective}" objective.`,
      );
  }
  const channels: Channel[] = input.channels.length
    ? [...new Set(input.channels)]
    : profile.channels.slice(0, 3);
  const target = (id: KpiId) => input.targets[id] ?? null;
  const kpis = [
    ...profile.primary.map((id) => ({ id, tier: 'primary' as const, target: target(id) })),
    ...profile.secondary.map((id) => ({ id, tier: 'secondary' as const, target: target(id) })),
  ];

  // Channels recommended for the objective get double weight, in profile order.
  const weights = channels.map((c) => {
    const rank = profile.channels.indexOf(c);
    return rank < 0 ? 1 : 2 + (profile.channels.length - rank) / profile.channels.length;
  });
  const total = weights.reduce((a, b) => a + b, 0);
  const cents = Math.round(input.budget * 100);
  const amounts = weights.map((w) => Math.floor((cents * w) / total));
  amounts[0] = (amounts[0] ?? 0) + cents - amounts.reduce((a, b) => a + b, 0);
  const budgetSplit = channels.map((channel, i) => ({
    channel,
    share: Math.round(((weights[i] ?? 0) / total) * 10_000) / 10_000,
    amount: (amounts[i] ?? 0) / 100,
  }));

  const span = daysBetween(input.startDate, input.endDate) + 1;
  let timeline: PlanSkeleton['timeline'];
  if (span < 7) {
    timeline = [{ phase: 'flight', start: input.startDate, end: input.endDate }];
  } else {
    const setup = Math.max(1, Math.round(span * 0.1));
    const learning = Math.max(2, Math.round(span * 0.25));
    timeline = [
      { phase: 'setup', start: input.startDate, end: addDays(input.startDate, setup - 1) },
      {
        phase: 'learning',
        start: addDays(input.startDate, setup),
        end: addDays(input.startDate, setup + learning - 1),
      },
      {
        phase: 'optimization',
        start: addDays(input.startDate, setup + learning),
        end: input.endDate,
      },
    ];
  }
  return {
    objective: input.objective,
    budget: input.budget,
    currency: input.currency,
    startDate: input.startDate,
    endDate: input.endDate,
    channels,
    audiences: input.audiences,
    products: input.products,
    kpis,
    budgetSplit,
    timeline,
  };
}

/** Human/AI-readable view of an objective's KPI profile. */
export function describeObjective(objective: Objective) {
  const p = OBJECTIVE_PROFILES[objective];
  const kpi = (id: KpiId) => ({ ...KPIS[id] });
  return {
    objective,
    primary: p.primary.map(kpi),
    secondary: p.secondary.map(kpi),
    misleading: p.misleading.map(kpi),
    channels: [...p.channels],
  };
}
