import { z } from 'zod';
import { CHANNELS, OBJECTIVES } from '../objectives.js';
import { Permission } from '../roles.js';
import { longText, optionalUrl, tags, text, type ResourceKindDef } from './types.js';

const P = Permission;
const domain = z
  .string()
  .trim()
  .toLowerCase()
  .regex(
    /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/,
    'Use a domain like example.com',
  );

export const researchSettingsKind: ResourceKindDef = {
  kind: 'research_settings',
  read: P.COMPANY_READ,
  write: P.RESEARCH_MANAGE,
  singleton: true,
  statuses: ['active'],
  initialStatus: 'active',
  data: z.object({ allowedDomains: z.array(domain).max(200).default([]) }),
  fields: [{ key: 'allowedDomains', type: 'tags' }],
};

export const competitorKind: ResourceKindDef = {
  kind: 'competitor',
  read: P.COMPANY_READ,
  write: P.RESEARCH_MANAGE,
  statuses: ['active', 'archived'],
  initialStatus: 'active',
  data: z.object({
    website: optionalUrl,
    positioning: longText(2000),
    strengths: tags(),
    weaknesses: tags(),
    channels: z.array(z.enum(CHANNELS)).max(10).default([]),
    priceLevel: z.enum(['', 'budget', 'mid', 'premium']).default(''),
    notes: longText(4000),
  }),
  fields: [
    { key: 'website', type: 'url' },
    { key: 'positioning', type: 'textarea' },
    { key: 'strengths', type: 'tags' },
    { key: 'weaknesses', type: 'tags' },
    { key: 'priceLevel', type: 'select', options: ['', 'budget', 'mid', 'premium'] },
    { key: 'notes', type: 'textarea' },
  ],
};

export const researchReportKind: ResourceKindDef = {
  kind: 'research_report',
  managed: 'generated',
  read: P.COMPANY_READ,
  write: P.RESEARCH_MANAGE,
  statuses: ['draft', 'final', 'archived'],
  initialStatus: 'draft',
  data: z.object({
    type: z.enum(['competitor', 'audience', 'trend', 'market']).default('market'),
    subject: text(300),
    summary: longText(20_000),
    findings: tags(50),
    sources: z
      .array(
        z.object({
          url: z.string().max(2048),
          title: z.string().max(300),
          fetchedAt: z.string().max(40),
        }),
      )
      .max(20)
      .default([]),
    generatedBy: z
      .object({ provider: z.string(), model: z.string(), mock: z.boolean() })
      .nullable()
      .default(null),
  }),
  fields: [
    { key: 'type', type: 'select', options: ['competitor', 'audience', 'trend', 'market'] },
    { key: 'subject', type: 'text' },
    { key: 'summary', type: 'textarea' },
    { key: 'findings', type: 'tags' },
  ],
};

export const strategyKind: ResourceKindDef = {
  kind: 'strategy',
  read: P.COMPANY_READ,
  write: P.RESEARCH_MANAGE,
  statuses: ['draft', 'in_review', 'approved', 'archived'],
  initialStatus: 'draft',
  transitions: {
    draft: ['in_review', 'archived'],
    in_review: ['draft', 'approved', 'archived'],
    approved: ['archived', 'draft'],
    archived: ['draft'],
  },
  transitionPermissions: { approved: P.APPROVALS_DECIDE },
  data: z.object({
    goals: longText(4000),
    positioning: longText(4000),
    messagingPillars: tags(10),
    targetAudiences: tags(),
    objectives: z.array(z.enum(OBJECTIVES)).max(9).default([]),
    horizon: text(60),
  }),
  fields: [
    { key: 'goals', type: 'textarea' },
    { key: 'positioning', type: 'textarea' },
    { key: 'messagingPillars', type: 'tags' },
    { key: 'targetAudiences', type: 'tags' },
    { key: 'horizon', type: 'text' },
  ],
};

const planKpi = z.object({
  id: z.string(),
  tier: z.enum(['primary', 'secondary']),
  target: z.number().nullable(),
});
export const campaignPlanKind: ResourceKindDef = {
  kind: 'campaign_plan',
  managed: 'generated',
  read: P.COMPANY_READ,
  write: P.RESEARCH_MANAGE,
  statuses: ['draft', 'in_review', 'approved', 'archived'],
  initialStatus: 'draft',
  transitions: {
    draft: ['in_review', 'archived'],
    in_review: ['draft', 'approved', 'archived'],
    approved: ['archived', 'draft'],
    archived: ['draft'],
  },
  transitionPermissions: { approved: P.SPEND_APPROVE },
  data: z.object({
    objective: z.enum(OBJECTIVES),
    budget: z.number().min(0).max(1e9),
    currency: z
      .string()
      .regex(/^[A-Z]{3}$/)
      .default('USD'),
    startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    channels: z.array(z.enum(CHANNELS)).min(1).max(6),
    audiences: tags(20),
    products: tags(20),
    kpis: z.array(planKpi).max(20).default([]),
    budgetSplit: z
      .array(
        z.object({
          channel: z.enum(CHANNELS),
          share: z.number().min(0).max(1),
          amount: z.number().min(0),
        }),
      )
      .max(6)
      .default([]),
    timeline: z
      .array(z.object({ phase: z.string(), start: z.string(), end: z.string() }))
      .max(10)
      .default([]),
    rationale: longText(10_000),
    strategyId: z.string().max(64).default(''),
  }),
  fields: [],
};
