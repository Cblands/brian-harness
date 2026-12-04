/** External MCP servers. */
export type McpTransport = 'stdio' | 'http';
export type McpStatus = 'disconnected' | 'connecting' | 'connected' | 'needs_login' | 'error';

export interface McpEnvVar {
  key: string;
  /** Empty in listings when secret (the value is stored encrypted). */
  value: string;
  secret: boolean;
}

/** A tool the server offers, with the user's per-tool choices. */
export interface McpToolEntry {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  enabled: boolean;
  /** Marked by the user as a write: calls become proposals under mcp.<server>.<tool>. */
  write: boolean;
}

export interface McpServerInfo {
  id: string;
  name: string;
  transport: McpTransport;
  command: string | null;
  args: string[];
  env: McpEnvVar[];
  url: string | null;
  enabled: boolean;
  status: McpStatus;
  lastError: string | null;
  tools: McpToolEntry[];
  /** HTTP servers: OAuth state (null when the server never asked for auth). */
  auth: { loggedIn: boolean; issuer: string | null; clientId: string | null } | null;
  createdAt: number;
}

/** Registry name for an external tool: <server>__<tool>, restricted to what model APIs accept. */
export function mcpToolName(server: string, tool: string): string {
  const clean = (s: string) => s.replace(/[^a-zA-Z0-9_-]+/g, '_');
  return `${clean(server)}__${clean(tool)}`.slice(0, 64);
}

/** Autonomy task kind for an external tool marked as a write. */
export function mcpTaskKind(server: string, tool: string): string {
  return `mcp.${server}.${tool}`;
}
