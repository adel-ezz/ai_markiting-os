import type { ZodObject, ZodRawShape } from 'zod';
import type { Permission } from '@amos/shared';
import type { RequestMeta } from '../../common/http/request-meta.js';

/**
 * read: no side effects. write: changes company data (needs autonomy >= 1, else approval).
 * sensitive: destructive/financial/external effects — ALWAYS requires human approval.
 */
export type ToolRisk = 'read' | 'write' | 'sensitive';

export interface ToolContext {
  companyId: string;
  userId: string;
  permissions: readonly Permission[];
  autonomyLevel: number;
  /** 'user': a person acting through a product screen (still subject to the risk policy). */
  source: 'chat' | 'mcp' | 'approval' | 'user';
  meta: RequestMeta;
  /** The approval being executed, when `source` is 'approval'. */
  approvalId?: string;
}

export interface ToolDefinition<S extends ZodRawShape = ZodRawShape> {
  /** MCP-compatible name: [a-z0-9_]. */
  name: string;
  description: string;
  input: ZodObject<S>;
  permission: Permission;
  risk: ToolRisk;
  run(ctx: ToolContext, input: Record<string, unknown>): Promise<unknown>;
}

export type ToolOutcome =
  | { status: 'executed'; output: unknown }
  | { status: 'approval_required'; approvalId: string }
  | { status: 'denied' | 'invalid' | 'error' | 'conflict'; error: string };
