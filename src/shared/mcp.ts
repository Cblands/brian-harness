/** External MCP servers. */
export type McpTransport = 'stdio' | 'http';
export type McpStatus = 'disconnected' | 'connecting' | 'connected' | 'needs_login' | 'error';

export interface McpEnvVar {
  key: string;
  /** Empty in listings when secret (the value is stored encrypted). */
  value: string;
  secret: boolean;
}

/**
 * A tool the server offers, with the user's per-tool choices. The description and input schema are the
 * server's own words and reach the model, so the user's choices hold only for the text they were made
 * for: `hash` records it.
 */
export interface McpToolEntry {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  /** Off until the user turns the tool on. */
  enabled: boolean;
  /** A write: calls become proposals under mcp.<server>.<tool>. True until the user says the tool only reads. */
  write: boolean;
  /** SHA-256 of the description and input schema the choices above were made for. */
  hash: string;
  /**
   * Why the tool is waiting for the user: `new` has never been turned on, `changed` was on until the
   * server changed its description or inputs. Absent once the user has turned it on.
   */
  review?: 'new' | 'changed';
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
