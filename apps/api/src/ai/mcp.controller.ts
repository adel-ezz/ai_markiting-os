import { All, Controller, HttpCode, Post, Req, Res } from '@nestjs/common';
import { ApiCookieAuth, ApiTags } from '@nestjs/swagger';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { IncomingMessage } from 'node:http';
import type { Request, Response } from 'express';
import { Permission } from '@amos/shared';
import { requestMeta } from '../common/http/request-meta.js';
import {
  AllowBearer,
  CurrentAuth,
  CurrentTenant,
  RequirePermission,
  type AuthContext,
  type TenantContext,
} from '../auth/auth.context.js';
import { BudgetService } from './budget.service.js';
import { ToolExecutor } from './tools/tool-executor.js';
import { ToolRegistry } from './tools/tool-registry.js';

/**
 * MCP endpoint (Streamable HTTP, stateless, JSON responses) built with the official SDK.
 * Authentication/CSRF/tenant/RBAC are enforced by the global guards before this runs; each tool
 * call goes through ToolExecutor exactly like chat tool calls. Only tools the caller is permitted
 * to use are listed. External MCP clients authenticate with OAuth 2.1 bearer tokens (PP-13,
 * ADR-0024): the token is bound to this company and its scopes narrow the role further —
 * mcp:tools:read exposes read tools only, mcp:tools:write adds write/sensitive tools (which still
 * need approvals exactly as in chat).
 */
@ApiTags('mcp')
@ApiCookieAuth()
@Controller({ path: 'companies/:companyId/mcp', version: '1' })
export class McpController {
  constructor(
    private readonly registry: ToolRegistry,
    private readonly executor: ToolExecutor,
    private readonly budget: BudgetService,
  ) {}

  @Post()
  @AllowBearer()
  @RequirePermission(Permission.AI_USE)
  async handle(
    @CurrentTenant() t: TenantContext,
    @CurrentAuth() a: AuthContext,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    const settings = await this.budget.getSettings({ companyId: t.companyId, userId: a.userId });
    const ctx = {
      companyId: t.companyId,
      userId: a.userId,
      permissions: t.permissions,
      autonomyLevel: settings.autonomyLevel,
      source: 'mcp' as const,
      meta: requestMeta(req),
    };
    const server = new McpServer({ name: 'ai-marketing-os', version: '0.25.0' });
    if (settings.enabled) {
      const scopes = a.oauth?.scopes;
      const allowed = (risk: string) =>
        !scopes || (risk === 'read' ? scopes.length > 0 : scopes.includes('mcp:tools:write'));
      for (const tool of this.registry.visibleTo(t.permissions).filter((x) => allowed(x.risk))) {
        server.registerTool(
          tool.name,
          {
            description: `${tool.description} (risk: ${tool.risk})`,
            inputSchema: tool.input.shape,
          },
          async (args: unknown) => {
            const outcome = await this.executor.execute(
              ctx,
              tool.name,
              args,
              a.oauth ? `Requested via MCP client ${a.oauth.clientId}` : 'Requested via MCP',
            );
            return {
              content: [{ type: 'text' as const, text: JSON.stringify(outcome) }],
              isError: outcome.status !== 'executed' && outcome.status !== 'approval_required',
            };
          },
        );
      }
    }
    const transport = new StreamableHTTPServerTransport({ enableJsonResponse: true }); // no session id generator = stateless;
    res.on('close', () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    // Express' req.auth (our AuthContext) is not the SDK's AuthInfo; tool handlers never read it.
    await transport.handleRequest(req as unknown as IncomingMessage, res, req.body);
  }

  @All()
  @HttpCode(405)
  @RequirePermission(Permission.AI_USE)
  notAllowed() {
    return {
      jsonrpc: '2.0',
      error: { code: -32000, message: 'Method not allowed (stateless MCP endpoint).' },
      id: null,
    };
  }
}
