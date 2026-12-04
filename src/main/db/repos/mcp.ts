import { ulid } from 'ulid';
import type { McpEnvVar, McpStatus, McpToolEntry, McpTransport } from '@shared/mcp';
import type { DB } from '../db';
import { str, type Row } from './row';

/** Non-secret OAuth state for an HTTP server. */
export interface McpAuthState {
  /** Client registration minus any secret (the secret is in mcp_secrets). */
  client?: Record<string, unknown>;
  discovery?: Record<string, unknown>;
  /** The loopback port the client was registered with (reused so the redirect URI matches). */
  redirectPort?: number;
  issuer?: string | null;
  /** Origin of the server URL this state and the stored tokens were issued for. */
  origin?: string;
}

export interface McpServerRow {
  id: string;
  name: string;
  transport: McpTransport;
  command: string | null;
  args: string[];
  /** Secret values are '' here (stored in mcp_secrets). */
  env: McpEnvVar[];
  url: string | null;
  enabled: boolean;
  auth: McpAuthState | null;
  status: McpStatus;
  lastError: string | null;
  tools: McpToolEntry[];
  createdAt: number;
}

function toServer(r: Row): McpServerRow {
  return {
    id: String(r.id),
    name: String(r.name),
    transport: r.transport as McpTransport,
    command: str(r.command),
    args: JSON.parse(String(r.args_json)) as string[],
    env: JSON.parse(String(r.env_json)) as McpEnvVar[],
    url: str(r.url),
    enabled: r.enabled === 1,
    auth: r.auth_json ? (JSON.parse(String(r.auth_json)) as McpAuthState) : null,
    status: r.status as McpStatus,
    lastError: str(r.last_error),
    tools: JSON.parse(String(r.tools_json)) as McpToolEntry[],
    createdAt: Number(r.created_at),
  };
}

export function createMcpRepo(db: DB) {
  const mcpServers = {
    list(): McpServerRow[] {
      return (db.prepare('SELECT * FROM mcp_servers ORDER BY name COLLATE NOCASE').all() as Row[]).map(toServer);
    },
    get(id: string): McpServerRow | null {
      const r = db.prepare('SELECT * FROM mcp_servers WHERE id = ?').get(id) as Row | undefined;
      return r ? toServer(r) : null;
    },
    byName(name: string): McpServerRow | null {
      const r = db.prepare('SELECT * FROM mcp_servers WHERE name = ? COLLATE NOCASE').get(name) as Row | undefined;
      return r ? toServer(r) : null;
    },
    create(s: Pick<McpServerRow, 'name' | 'transport' | 'command' | 'args' | 'env' | 'url'>): McpServerRow {
      if (this.byName(s.name)) throw new Error(`An MCP server named "${s.name}" already exists`);
      const id = ulid();
      db.prepare('INSERT INTO mcp_servers (id, name, transport, command, args_json, env_json, url, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(
        id,
        s.name,
        s.transport,
        s.command,
        JSON.stringify(s.args),
        JSON.stringify(s.env),
        s.url,
        Date.now(),
      );
      return this.get(id)!;
    },
    update(id: string, patch: Partial<Omit<McpServerRow, 'id' | 'createdAt'>>): McpServerRow {
      const cur = this.get(id);
      if (!cur) throw new Error('Unknown MCP server');
      const n = { ...cur, ...patch };
      db.prepare(
        `UPDATE mcp_servers SET name = ?, transport = ?, command = ?, args_json = ?, env_json = ?, url = ?, enabled = ?, auth_json = ?, status = ?, last_error = ?, tools_json = ? WHERE id = ?`,
      ).run(
        n.name,
        n.transport,
        n.command,
        JSON.stringify(n.args),
        JSON.stringify(n.env),
        n.url,
        n.enabled ? 1 : 0,
        n.auth ? JSON.stringify(n.auth) : null,
        n.status,
        n.lastError,
        JSON.stringify(n.tools),
        id,
      );
      return this.get(id)!;
    },
    delete(id: string): void {
      db.transaction(() => {
        db.prepare('DELETE FROM mcp_servers WHERE id = ?').run(id);
        db.prepare("DELETE FROM mcp_secrets WHERE key LIKE ? || '%'").run(`mcp:${id}:`);
      })();
    },
  };
  const mcpSecrets = {
    get(key: string): Buffer | null {
      const r = db.prepare('SELECT ciphertext FROM mcp_secrets WHERE key = ?').get(key) as { ciphertext: Buffer } | undefined;
      return r?.ciphertext ?? null;
    },
    set(key: string, ciphertext: Buffer): void {
      db.prepare('INSERT INTO mcp_secrets (key, ciphertext) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET ciphertext = excluded.ciphertext').run(
        key,
        ciphertext,
      );
    },
    delete(key: string): void {
      db.prepare('DELETE FROM mcp_secrets WHERE key = ?').run(key);
    },
  };
  return { mcpServers, mcpSecrets };
}
