import { Injectable } from '@nestjs/common';
import { ErrorCode } from '@amos/shared';
import { AppException } from '../../common/errors/app.exception.js';
import { Db } from '../../database/db.service.js';
import { AuditService } from '../../audit/audit.service.js';
import { ApprovalsService } from '../../approvals/approvals.service.js';
import { CompaniesService } from '../../companies/companies.service.js';
import { redactSecrets, truncate } from '../guardrails.js';
import { ToolRegistry } from './tool-registry.js';
import type { ToolContext, ToolOutcome } from './tool.types.js';

const MAX_OUTPUT_CHARS = 4_000;

/** Redacts secrets and bounds size; oversized output is returned as a truncated string. */
export function sanitizeOutput(output: unknown): unknown {
  const redacted = deepRedact(output ?? null);
  const json = JSON.stringify(redacted);
  return json.length <= MAX_OUTPUT_CHARS ? redacted : truncate(json, MAX_OUTPUT_CHARS);
}

function deepRedact(value: unknown): unknown {
  if (typeof value === 'string') return redactSecrets(value);
  if (Array.isArray(value)) return value.map(deepRedact);
  if (value instanceof Date) return value.toISOString();
  if (value && typeof value === 'object')
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, deepRedact(v)]));
  return value;
}

/**
 * Enforces every policy before an AI-requested tool runs (ADR-0011):
 * registry membership → caller permission → input validation → risk/autonomy policy (approval)
 * → execution through the normal service layer (RLS + audit) → output redaction/truncation.
 * The model's request is never trusted; every decision is audited.
 */
@Injectable()
export class ToolExecutor {
  constructor(
    private readonly registry: ToolRegistry,
    private readonly approvals: ApprovalsService,
    private readonly audit: AuditService,
    private readonly db: Db,
    private readonly companies: CompaniesService,
  ) {}

  async execute(
    ctx: ToolContext,
    name: string,
    rawArgs: unknown,
    reason = 'AI tool call',
  ): Promise<ToolOutcome> {
    const tool = this.registry.get(name);
    if (!tool) return this.reject(ctx, name, 'denied', 'Unknown tool.');
    if (!ctx.permissions.includes(tool.permission))
      return this.reject(ctx, name, 'denied', 'Permission denied for this tool.');

    const parsed = tool.input.safeParse(rawArgs ?? {});
    if (!parsed.success) return this.reject(ctx, name, 'invalid', 'Invalid tool arguments.');

    const needsApproval =
      ctx.source !== 'approval' &&
      (tool.risk === 'sensitive' || (tool.risk === 'write' && ctx.autonomyLevel < 1));
    if (needsApproval) {
      try {
        const approvalId = await this.approvals.request(ctx, {
          actionType: tool.name,
          payload: parsed.data,
          reason,
        });
        return { status: 'approval_required', approvalId };
      } catch (err) {
        if (err instanceof AppException && err.code === ErrorCode.CONFLICT) {
          await this.record(ctx, name, 'failure', { status: 'conflict', error: err.message });
          return { status: 'conflict', error: err.message };
        }
        throw err;
      }
    }

    // Execution-time re-validation: the actor's role is re-read from the database, so a revoked
    // membership or downgraded role takes effect even for long runs and queued approvals.
    const current = await this.companies.currentPermissions(ctx.companyId, ctx.userId);
    if (!current.includes(tool.permission))
      return this.reject(ctx, name, 'denied', 'Permission no longer granted for this tool.');

    try {
      const output = await tool.run(ctx, parsed.data);
      await this.record(ctx, name, 'success', {});
      return { status: 'executed', output: sanitizeOutput(output) };
    } catch (err) {
      const message = err instanceof AppException ? err.message : 'Tool execution failed.';
      await this.record(ctx, name, 'failure', { error: message });
      return { status: 'error', error: message };
    }
  }

  private async reject(
    ctx: ToolContext,
    name: string,
    status: 'denied' | 'invalid',
    error: string,
  ): Promise<ToolOutcome> {
    await this.record(ctx, name, 'failure', { status, error });
    return { status, error };
  }

  private record(
    ctx: ToolContext,
    tool: string,
    outcome: 'success' | 'failure',
    extra: Record<string, unknown>,
  ): Promise<void> {
    return this.db.tx({ companyId: ctx.companyId, userId: ctx.userId }, (tx) =>
      this.audit.record(
        tx,
        {
          action: 'ai.tool',
          companyId: ctx.companyId,
          actorUserId: ctx.userId,
          targetType: 'tool',
          targetId: tool.slice(0, 64),
          outcome,
          metadata: { source: ctx.source, ...extra },
        },
        ctx.meta,
      ),
    );
  }
}
