import { z } from 'zod';
import { OBJECTIVES, type Objective } from './objectives.js';
import type { AdPlatform } from './ads.js';

export const CAMPAIGN_STATUSES = [
  'draft',
  'pending_approval',
  'scheduled',
  'active',
  'paused',
  'completed',
  'archived',
] as const;
export type CampaignStatus = (typeof CAMPAIGN_STATUSES)[number];

/** Statuses whose budget counts against the company's committed-budget limit. */
export const COMMITTED_STATUSES: readonly CampaignStatus[] = [
  'pending_approval',
  'scheduled',
  'active',
  'paused',
];

const money = z.number().positive().max(10_000_000);
const isoDateTime = z.iso.datetime({ offset: true });

const campaignFields = {
  name: z.string().trim().min(2).max(200),
  objective: z.enum(OBJECTIVES),
  connectionId: z.uuid(),
  planId: z.uuid().nullable().default(null),
  creativeIds: z.array(z.uuid()).min(1).max(20),
  /** Major currency units of the connected account. */
  dailyBudget: money,
  totalBudget: money,
  startAt: isoDateTime.nullable().default(null),
  endAt: isoDateTime.nullable().default(null),
};

function checkBudgetsAndDates(
  v: { dailyBudget: number; totalBudget: number; startAt: string | null; endAt: string | null },
  ctx: z.RefinementCtx,
) {
  if (v.totalBudget < v.dailyBudget)
    ctx.addIssue({
      code: 'custom',
      path: ['totalBudget'],
      message: 'Total must be ≥ daily budget',
    });
  if (v.startAt && v.endAt && Date.parse(v.endAt) <= Date.parse(v.startAt))
    ctx.addIssue({ code: 'custom', path: ['endAt'], message: 'End must be after start' });
}

export const campaignCreateSchema = z
  .strictObject(campaignFields)
  .superRefine(checkBudgetsAndDates);
export type CampaignCreate = z.infer<typeof campaignCreateSchema>;

/** Full replacement of the editable fields, with optimistic locking. */
export const campaignUpdateSchema = z
  .strictObject({ ...campaignFields, version: z.number().int().positive() })
  .superRefine(checkBudgetsAndDates);
export type CampaignUpdate = z.infer<typeof campaignUpdateSchema>;

export const campaignVersionSchema = z.strictObject({ version: z.number().int().positive() });

export interface CampaignView {
  id: string;
  name: string;
  objective: Objective;
  platform: AdPlatform;
  connectionId: string;
  mode: 'mock' | 'live';
  planId: string | null;
  creativeIds: string[];
  currency: string;
  dailyBudgetMicros: number;
  totalBudgetMicros: number;
  startAt: string | null;
  endAt: string | null;
  status: CampaignStatus;
  approvalId: string | null;
  externalCampaignId: string | null;
  lastError: string;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export const spendControlsSchema = z.strictObject({
  currency: z.string().regex(/^[A-Z]{3}$/),
  /** Max sum of total budgets of campaigns that are pending, scheduled, active or paused. */
  committedBudgetLimit: z.number().min(0).max(100_000_000),
  /** Max daily budget for a single campaign (also caps platform budget changes). */
  maxDailyBudget: z.number().min(0).max(10_000_000),
  /** Four-eyes rule: the person who requested a spend action cannot approve it. */
  requireSeparateApprover: z.boolean(),
  version: z.number().int().min(0),
});
export type SpendControlsInput = z.infer<typeof spendControlsSchema>;

export const emergencyStopSchema = z.strictObject({
  reason: z.string().trim().min(3).max(500),
});

export interface SpendControlsView {
  configured: boolean;
  currency: string;
  committedBudgetLimitMicros: number;
  maxDailyBudgetMicros: number;
  requireSeparateApprover: boolean;
  committedMicros: number;
  emergencyStop: boolean;
  emergencyReason: string;
  emergencyAt: string | null;
  version: number;
}

export const toMicros = (major: number): number => Math.round(major * 1_000_000);
