import { z } from 'zod';
import type { McpServerInfo } from '../mcp';
import { id } from './common';

const mcpInput = z.object({
  name: z.string().min(1).max(40),
  transport: z.enum(['stdio', 'http']),
  command: z.string().max(1000).nullable().optional(),
  args: z.array(z.string().max(2000)).max(100).optional(),
  env: z
    .array(z.object({ key: z.string().min(1).max(200), value: z.string().max(20_000), secret: z.boolean() }))
    .max(100)
    .optional(),
  url: z.string().max(2000).nullable().optional(),
});

export const mcpRequests = {
  'mcp:list': z.void(),
  'mcp:create': mcpInput,
  'mcp:update': z.object({ id, patch: mcpInput.partial().extend({ enabled: z.boolean().optional() }) }),
  'mcp:delete': z.object({ id }),
  'mcp:connect': z.object({ id }),
  'mcp:disconnect': z.object({ id }),
  /** OAuth sign-in in the browser (HTTP servers). */
  'mcp:login': z.object({ id }),
  'mcp:logout': z.object({ id }),
  'mcp:setTool': z.object({ id, tool: z.string().min(1).max(200), enabled: z.boolean().optional(), write: z.boolean().optional() }),
  /** A Claude Code style {"mcpServers": {...}} blob. */
  'mcp:import': z.object({ json: z.string().min(2).max(200_000) }),
} as const;

export interface McpResponses {
  'mcp:list': McpServerInfo[];
  'mcp:create': McpServerInfo;
  'mcp:update': McpServerInfo;
  'mcp:delete': void;
  'mcp:connect': McpServerInfo;
  'mcp:disconnect': McpServerInfo;
  'mcp:login': McpServerInfo;
  'mcp:logout': McpServerInfo;
  'mcp:setTool': McpServerInfo;
  'mcp:import': McpServerInfo[];
}

export interface McpPushes {
  /** MCP servers or their tools changed (status, listing, login). */
  'mcp:changed': void;
}
