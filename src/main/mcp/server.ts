/**
 * Brian's stdio MCP server, a separate build entry spawned by the claude
 * and codex CLIs with ELECTRON_RUN_AS_NODE=1. It holds no state and no secrets: it reads a
 * one-time token file (BRIAN_MCP_TOKEN_FILE; the token is never in argv) and forwards
 * tools/list and tools/call to the running app, which executes them with its registry.
 * Must not import electron or anything from the main process.
 */
import { readFileSync } from 'node:fs';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';

interface Spec {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

async function main(): Promise<void> {
  const file = process.env.BRIAN_MCP_TOKEN_FILE;
  if (!file) throw new Error('BRIAN_MCP_TOKEN_FILE is not set');
  const { url, token } = JSON.parse(readFileSync(file, 'utf8')) as { url: string; token: string };
  const call = async (path: string, body?: unknown) => {
    const res = await fetch(`${url}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`Brian answered ${res.status}: ${await res.text()}`);
    return res.json() as Promise<unknown>;
  };

  const server = new Server({ name: 'brian', version: '0.1.0' }, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, async () => {
    const { tools } = (await call('/tools')) as { tools: Spec[] };
    return { tools: tools.map((t) => ({ name: t.name, description: t.description, inputSchema: { type: 'object', ...t.inputSchema } as { type: 'object' } })) };
  });
  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    try {
      const r = (await call('/call', { name: req.params.name, input: req.params.arguments ?? {} })) as { output: string; isError: boolean };
      return { content: [{ type: 'text' as const, text: r.output }], isError: r.isError };
    } catch (e) {
      return { content: [{ type: 'text' as const, text: e instanceof Error ? e.message : String(e) }], isError: true };
    }
  });
  await server.connect(new StdioServerTransport());
}

main().catch((e: unknown) => {
  process.stderr.write(`brian mcp server: ${e instanceof Error ? e.message : String(e)}\n`);
  process.exit(1);
});
