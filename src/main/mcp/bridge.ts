import { randomBytes } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { join } from 'node:path';
import type { McpLaunch } from '../backends/types';
import type { ToolCtx, ToolRegistry } from '../tools/registry';

export type { McpLaunch };

export interface BridgeSession {
  launch: McpLaunch;
  close(): void;
}

interface Session {
  ctx: ToolCtx;
  tools: Set<string>;
  file: string;
}

/**
 * The main-process side of Brian's MCP server. CLI backends spawn the
 * stdio server (`out/main/mcp-server.js`, run with ELECTRON_RUN_AS_NODE=1); it forwards
 * tools/list and tools/call here over 127.0.0.1 with a one-time bearer token read from a
 * 0600 file. Each token is bound to one turn's context and allowed tools, so the same
 * registry (and the same proposal rules for writes) serves every backend.
 */
export class McpBridge {
  private server: Server | null = null;
  private port = 0;
  private readonly sessions = new Map<string, Session>();

  constructor(
    private readonly deps: {
      registry: Pick<ToolRegistry, 'specs' | 'call'>;
      /** Where token files go (under userData). */
      dir: string;
      /** The built stdio server script and the binary that runs it as Node. */
      serverScript: string;
      nodeBinary: string;
    },
  ) {}

  private starting: Promise<void> | null = null;

  /** Opens a session once the bridge is listening (starting it if needed). */
  async session(ctx: ToolCtx, tools: string[]): Promise<BridgeSession> {
    await this.start();
    return this.open(ctx, tools);
  }

  start(): Promise<void> {
    this.starting ??= this.listen();
    return this.starting;
  }

  private async listen(): Promise<void> {
    if (this.server) return;
    mkdirSync(this.deps.dir, { recursive: true, mode: 0o700 });
    // Token files from a previous run are stale.
    rmSync(this.deps.dir, { recursive: true, force: true });
    mkdirSync(this.deps.dir, { recursive: true, mode: 0o700 });
    this.server = createServer((req, res) => void this.handle(req, res));
    await new Promise<void>((resolve) => this.server!.listen(0, '127.0.0.1', resolve));
    const addr = this.server.address();
    this.port = typeof addr === 'object' && addr ? addr.port : 0;
  }

  stop(): void {
    for (const s of this.sessions.values()) rmSync(s.file, { force: true });
    this.sessions.clear();
    this.server?.close();
    this.server = null;
    this.starting = null;
  }

  /** A session for one turn; close() revokes the token and deletes its file. */
  open(ctx: ToolCtx, tools: string[]): BridgeSession {
    if (!this.server) throw new Error('MCP bridge not started');
    const token = randomBytes(32).toString('hex');
    const file = join(this.deps.dir, `${randomBytes(8).toString('hex')}.json`);
    writeFileSync(file, JSON.stringify({ url: `http://127.0.0.1:${this.port}`, token }), { mode: 0o600 });
    this.sessions.set(token, { ctx, tools: new Set(tools), file });
    return {
      launch: {
        command: this.deps.nodeBinary,
        args: [this.deps.serverScript],
        env: { ELECTRON_RUN_AS_NODE: '1', BRIAN_MCP_TOKEN_FILE: file },
        tools,
      },
      close: () => {
        this.sessions.delete(token);
        rmSync(file, { force: true });
      },
    };
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    const token = /^Bearer (\w+)$/.exec(req.headers.authorization ?? '')?.[1];
    const session = token ? this.sessions.get(token) : undefined;
    if (!session) return send(401, { error: 'unknown or expired token' });
    if (req.method === 'GET' && req.url === '/tools') return send(200, { tools: this.deps.registry.specs([...session.tools]) });
    if (req.method === 'POST' && req.url === '/call') {
      let raw = '';
      for await (const chunk of req) {
        raw += chunk;
        if (raw.length > 2_000_000) return send(413, { error: 'too large' });
      }
      let body: { name?: unknown; input?: unknown };
      try {
        body = JSON.parse(raw) as { name?: unknown; input?: unknown };
      } catch {
        return send(400, { error: 'bad json' });
      }
      const name = typeof body.name === 'string' ? body.name : '';
      if (!session.tools.has(name)) return send(200, { output: `Tool ${name} is not enabled for this turn`, isError: true });
      return send(200, await this.deps.registry.call(name, body.input, session.ctx));
    }
    send(404, { error: 'not found' });
  }
}
