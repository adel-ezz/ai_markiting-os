import { z } from 'zod';
import { Permission } from '../roles.js';
import { hexColor, longText, optionalUrl, tags, text, type ResourceKindDef } from './types.js';

const P = Permission;

export const companyProfileKind: ResourceKindDef = {
  kind: 'company_profile',
  read: P.COMPANY_READ,
  write: P.WORKSPACE_MANAGE,
  singleton: true,
  statuses: ['draft', 'complete'],
  initialStatus: 'draft',
  data: z.object({
    industry: text(120),
    website: optionalUrl,
    description: longText(4000),
    valueProposition: longText(2000),
    markets: tags(),
    languages: tags(10),
    knownCompetitors: tags(),
  }),
  fields: [
    { key: 'industry', type: 'text', required: true },
    { key: 'website', type: 'url' },
    { key: 'description', type: 'textarea' },
    { key: 'valueProposition', type: 'textarea' },
    { key: 'markets', type: 'tags' },
    { key: 'languages', type: 'tags' },
    { key: 'knownCompetitors', type: 'tags' },
  ],
};

export const brandKitDataSchema = z.object({
  voice: longText(4000),
  toneAttributes: tags(20),
  colors: z.array(hexColor).max(20).default([]),
  fonts: tags(10),
  bannedTerms: tags(200),
  requiredPhrases: tags(20),
  disclaimer: longText(1000),
  maxExclamations: z.number().int().min(0).max(20).default(2),
  allowAllCapsWords: z.boolean().default(false),
  maxLength: z.number().int().min(0).max(100_000).default(0),
});

export const brandKitKind: ResourceKindDef = {
  kind: 'brand_kit',
  read: P.COMPANY_READ,
  write: P.WORKSPACE_MANAGE,
  singleton: true,
  statuses: ['draft', 'active'],
  initialStatus: 'draft',
  data: brandKitDataSchema,
  fields: [
    { key: 'voice', type: 'textarea' },
    { key: 'toneAttributes', type: 'tags' },
    { key: 'colors', type: 'color-list' },
    { key: 'fonts', type: 'tags' },
    { key: 'bannedTerms', type: 'tags' },
    { key: 'requiredPhrases', type: 'tags' },
    { key: 'disclaimer', type: 'textarea' },
    { key: 'maxExclamations', type: 'number' },
    { key: 'allowAllCapsWords', type: 'boolean' },
    { key: 'maxLength', type: 'number' },
  ],
};

export const productKind: ResourceKindDef = {
  kind: 'product',
  read: P.COMPANY_READ,
  write: P.WORKSPACE_MANAGE,
  statuses: ['active', 'archived'],
  initialStatus: 'active',
  data: z.object({
    type: z.enum(['product', 'service']).default('product'),
    category: text(120),
    description: longText(4000),
    price: z.number().min(0).max(1e9).nullable().default(null),
    currency: z
      .string()
      .regex(/^[A-Z]{3}$/)
      .or(z.literal(''))
      .default(''),
    url: optionalUrl,
    features: tags(),
    benefits: tags(),
  }),
  fields: [
    { key: 'type', type: 'select', options: ['product', 'service'] },
    { key: 'category', type: 'text' },
    { key: 'description', type: 'textarea' },
    { key: 'price', type: 'number' },
    { key: 'currency', type: 'text' },
    { key: 'url', type: 'url' },
    { key: 'features', type: 'tags' },
    { key: 'benefits', type: 'tags' },
  ],
};

export const audienceKind: ResourceKindDef = {
  kind: 'audience',
  read: P.COMPANY_READ,
  write: P.WORKSPACE_MANAGE,
  statuses: ['active', 'archived'],
  initialStatus: 'active',
  data: z.object({
    description: longText(4000),
    ageMin: z.number().int().min(13).max(100).nullable().default(null),
    ageMax: z.number().int().min(13).max(100).nullable().default(null),
    locations: tags(),
    languages: tags(10),
    interests: tags(),
    painPoints: tags(),
  }),
  fields: [
    { key: 'description', type: 'textarea' },
    { key: 'ageMin', type: 'number' },
    { key: 'ageMax', type: 'number' },
    { key: 'locations', type: 'tags' },
    { key: 'languages', type: 'tags' },
    { key: 'interests', type: 'tags' },
    { key: 'painPoints', type: 'tags' },
  ],
};
