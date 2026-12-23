import type { BrandCheckResult } from './brand.js';
import { z } from 'zod';

export const AUTONOMY_LEVELS = [0, 1, 2, 3] as const;

export const aiRunRequestSchema = z.object({
  message: z.string().trim().min(1).max(8_000),
  conversationId: z.uuid().optional(),
});
export type AiRunRequest = z.infer<typeof aiRunRequestSchema>;

export const aiSettingsSchema = z.object({
  enabled: z.boolean(),
  provider: z.string().trim().min(1).max(50),
  model: z.string().trim().min(1).max(100),
  monthlyTokenLimit: z.number().int().min(0).max(1_000_000_000),
  monthlyCostLimitMicros: z.number().int().min(0).max(1_000_000_000_000),
  perRequestMaxTokens: z.number().int().min(64).max(32_000),
  redactPii: z.boolean(),
  /** Vault secret holding the company's own API key for a real provider (null for mock). */
  credentialSecretId: z.uuid().nullable(),
  autonomyLevel: z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)]),
});
export type AiSettings = z.infer<typeof aiSettingsSchema>;
export const updateAiSettingsSchema = aiSettingsSchema
  .partial()
  .refine((v) => Object.keys(v).length > 0, 'At least one field is required');

/** A registered LLM provider and its models (GET /ai/providers). */
export interface AiProviderInfo {
  id: string;
  mock: boolean;
  requiresCredential: boolean;
  models: {
    id: string;
    inputMicrosPer1k: number;
    outputMicrosPer1k: number;
    contextTokens: number;
  }[];
}

export const createKnowledgeDocumentSchema = z.object({
  title: z.string().trim().min(1).max(200),
  content: z.string().min(1).max(200_000),
  sourceType: z.enum(['manual', 'brand', 'product', 'policy', 'research']).default('manual'),
});
export type CreateKnowledgeDocument = z.infer<typeof createKnowledgeDocumentSchema>;

export const knowledgeSearchSchema = z.object({
  q: z.string().trim().min(2).max(500),
  limit: z.coerce.number().int().min(1).max(20).default(5),
});

export const approvalDecisionSchema = z.object({
  decision: z.enum(['approve', 'reject']),
  note: z.string().trim().max(1_000).optional(),
});

export interface AiRunResponse {
  conversationId: string;
  reply: string;
  provider: string;
  model: string;
  /** True when the response came from a mock provider with synthetic output. */
  mock: boolean;
  toolCalls: {
    tool: string;
    status: 'executed' | 'approval_required' | 'denied' | 'invalid' | 'error' | 'conflict';
    approvalId?: string;
  }[];
  citations: { documentId: string; title: string }[];
  usage: { inputTokens: number; outputTokens: number; costMicros: number };
  /** Brand-kit compliance of the reply (enforced for publishable content in later phases). */
  brand: BrandCheckResult;
}

/** One capability's readiness (GET /companies/:id/ai/readiness). Computed locally, no network. */
export interface AiCapabilityReadiness {
  capability: 'text' | 'image' | 'video' | 'embedding';
  provider: string;
  model: string;
  /** Provider adapter registered in this server (enabled by the operator via env). */
  registered: boolean;
  mock: boolean;
  requiresCredential: boolean;
  /** A company credential is selected and stored for this provider. */
  credentialReady: boolean;
  /** Ready to make a real (non-mock) call; never claims a call was verified live. */
  ready: boolean;
  issues: string[];
}
export interface AiReadiness {
  capabilities: AiCapabilityReadiness[];
  /** Real providers the operator has enabled on this server, per capability. */
  available: { text: string[]; image: string[]; video: string[] };
}
