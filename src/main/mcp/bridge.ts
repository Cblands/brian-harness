import { randomBytes } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server as HttpServer, type ServerResponse } from 'node:http';
import { join } from 'node:path';
import type { Server } from '@modelcontextprotocol/sdk/server/index.js';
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
  /** Calls made so far, and how many the turn may make (null: no limit of the bridge's own). */
  calls: number;
  maxCalls: number | null;
  /** Set when the turn ended. A request that was let in before that finds it here. */
  closed: boolean;
}

/** The MCP SDK's server half is loaded by the first request, not when the app starts (docs/architecture.md, "Startup"). */
async function loadSdk() {
  const [{ Server }, { StreamableHTTPServerTransport }, { CallToolRequestSchema, ListToolsRequestSchema }] = await Promise.all([
    import('@modelcontextprotocol/sdk/server/index.js'),
    import('@modelcontextprotocol/sdk/server/streamableHttp.js'),
    import('@modelcontextprotocol/sdk/types.js'),
  ]);
  return { Server, StreamableHTTPServerTransport, CallToolRequestSchema, ListToolsRequestSchema };
}
type Sdk = Awaited<ReturnType<typeof loadSdk>>;

/** The largest request body the bridge reads. */
const MAX_BODY = 2_000_000;

/**
 * Brian's MCP server. The `claude` and `codex` command-line tools connect to it over HTTP on
 * 127.0.0.1 (MCP's Streamable HTTP transport) and send a bearer token that is made for one turn and
 * bound to that turn's context and allowed tools, so the same registry (and the same proposal
 * rules for writes) serves every backend. Nothing is started to reach it: there is no helper
 * program, so the app does not need to be able to run itself as plain Node.
 *
 * The token reaches a tool in a 0600 file (Claude Code's `--mcp-config`) or in its environment
 * (Codex's `bearer_token_env_var`), never on a command line. A request is answered only when it
 * was addressed to 127.0.0.1 and carries no `Origin`: a web page cannot name the port as its own
 * host, and a browser always says where a cross-site request came from.
 */
export class McpBridge {
  private server: HttpServer | null = null;
  private port = 0;
  private readonly sessions = new Map<string, Session>();

  constructor(
    private readonly deps: {
      registry: Pick<ToolRegistry, 'specs' | 'call'>;
      /** Where the per-turn files that name the endpoint and the token go (under userData). */
      dir: string;
    },
  ) {}

  private starting: Promise<void> | null = null;

  /** Opens a session once the bridge is listening (starting it if needed). */
  async session(ctx: ToolCtx, tools: string[], maxCalls: number | null = null): Promise<BridgeSession> {
    await this.start();
    return this.open(ctx, tools, maxCalls);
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
    this.server = createServer((req, res) => {
      // A request can fail anywhere: a client killed while it sends, an SDK that does not load. It fails alone.
      this.handle(req, res).catch((e: unknown) => {
        if (res.headersSent || res.writableEnded) return void res.destroy();
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: e instanceof Error ? e.message : String(e) }));
      });
    });
    await new Promise<void>((resolve) => this.server!.listen(0, '127.0.0.1', resolve));
    const addr = this.server.address();
    this.port = typeof addr === 'object' && addr ? addr.port : 0;
  }

  stop(): void {
    for (const s of this.sessions.values()) {
      s.closed = true;
      rmSync(s.file, { force: true });
    }
    this.sessions.clear();
    this.server?.close();
    this.server = null;
    this.starting = null;
  }

  /**
   * A session for one turn; close() revokes the token and deletes its file. `maxCalls` is the most
   * tool calls the turn may make: a chat turn on a command-line tool gets the limit an API turn has.
   */
  open(ctx: ToolCtx, tools: string[], maxCalls: number | null = null): BridgeSession {
    if (!this.server) throw new Error('MCP bridge not started');
    const token = randomBytes(32).toString('hex');
    const url = `http://127.0.0.1:${this.port}/mcp`;
    const file = join(this.deps.dir, `${randomBytes(8).toString('hex')}.json`);
    writeFileSync(file, JSON.stringify({ mcpServers: { brian: { type: 'http', url, headers: { Authorization: `Bearer ${token}` } } } }), { mode: 0o600 });
    const session: Session = { ctx, tools: new Set(tools), file, calls: 0, maxCalls, closed: false };
    this.sessions.set(token, session);
    return {
      launch: { url, token, configFile: file, tools },
      close: () => {
        session.closed = true;
        this.sessions.delete(token);
        rmSync(file, { force: true });
      },
    };
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const send = (status: number, error: string) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error }));
    };
    if (req.headers.host !== `127.0.0.1:${this.port}` || req.headers.origin !== undefined) return send(403, 'not a local MCP client');
    const token = /^Bearer (\w+)$/.exec(req.headers.authorization ?? '')?.[1];
    const session = token ? this.sessions.get(token) : undefined;
    if (!session) return send(401, 'unknown or expired token');
    if (req.url !== '/mcp') return send(404, 'not found');
    // One request, one answer: no session to resume and no stream to listen on.
    if (req.method !== 'POST') return send(405, 'POST only');
    let raw = '';
    for await (const chunk of req) {
      raw += chunk;
      if (raw.length > MAX_BODY) return send(413, 'too large');
    }
    let body: unknown;
    try {
      body = JSON.parse(raw);
    } catch {
      return send(400, 'bad json');
    }
    const sdk = await loadSdk();
    // The token was good when the request came in. The turn may have ended while its body was read.
    if (session.closed) return send(401, 'unknown or expired token');
    const server = this.mcpServer(session, sdk);
    const transport = new sdk.StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => void server.close());
    await server.connect(transport);
    await transport.handleRequest(req, res, body);
  }

  /** The MCP side of one request: this session's tools and nothing else. */
  private mcpServer(session: Session, sdk: Sdk): Server {
    const server = new sdk.Server({ name: 'brian', version: '1.0.0' }, { capabilities: { tools: {} } });
    server.setRequestHandler(sdk.ListToolsRequestSchema, () => ({
      tools: this.deps.registry
        .specs([...session.tools])
        .map((t) => ({ name: t.name, description: t.description, inputSchema: { type: 'object', ...t.inputSchema } as { type: 'object' } })),
    }));
    server.setRequestHandler(sdk.CallToolRequestSchema, async (req) => {
      const { name } = req.params;
      const r = session.closed
        ? { output: 'This turn has ended; its tools are closed.', isError: true }
        : !session.tools.has(name)
          ? { output: `Tool ${name} is not enabled for this turn`, isError: true }
          : session.maxCalls !== null && ++session.calls > session.maxCalls
            ? { output: `Tool call limit (${session.maxCalls}) reached for this turn; answer with what you have.`, isError: true }
            : await this.deps.registry.call(name, req.params.arguments ?? {}, session.ctx);
      return { content: [{ type: 'text' as const, text: r.output }], isError: r.isError };
    });
    return server;
  }
}
