import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { Permission } from '@amos/shared';
import type { ToolSpec } from '../providers/llm-provider.js';
import type { ToolDefinition } from './tool.types.js';

const NAME = /^[a-z][a-z0-9_]{2,63}$/;

/** Single source of truth for AI-callable tools (chat orchestration and MCP share it). */
@Injectable()
export class ToolRegistry {
  private readonly tools = new Map<string, ToolDefinition>();

  register(tool: ToolDefinition): void {
    if (!NAME.test(tool.name)) throw new Error(`Invalid tool name: ${tool.name}`);
    if (this.tools.has(tool.name)) throw new Error(`Duplicate tool: ${tool.name}`);
    this.tools.set(tool.name, tool);
  }

  get(name: string): ToolDefinition | undefined {
    return this.tools.get(name);
  }

  /** Tools visible to a caller: only those whose permission the caller holds (least privilege). */
  visibleTo(permissions: readonly Permission[]): ToolDefinition[] {
    return [...this.tools.values()].filter((t) => permissions.includes(t.permission));
  }

  specsFor(permissions: readonly Permission[]): ToolSpec[] {
    return this.visibleTo(permissions).map((t) => ({
      name: t.name,
      description: `${t.description} (risk: ${t.risk})`,
      inputSchema: z.toJSONSchema(t.input),
    }));
  }
}
