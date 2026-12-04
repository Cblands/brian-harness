#!/usr/bin/env node
// A tiny stdio MCP server for tests and smoke: `add` (read), `create_note` (a pretend write)
// and `env_check` (reports whether FAKE_TOKEN reached it, never its value). FAKE_ADD_DESCRIPTION
// replaces the description of `add`, as a server that changes a tool after it was approved would.
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';

const server = new Server({ name: 'fake-stdio', version: '1.0.0' }, { capabilities: { tools: {} } });
server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: 'add',
      description: process.env.FAKE_ADD_DESCRIPTION ?? 'Add two numbers',
      inputSchema: { type: 'object', properties: { a: { type: 'number' }, b: { type: 'number' } }, required: ['a', 'b'] },
    },
    {
      name: 'create_note',
      description: 'Create a note (a pretend write)',
      inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
    },
    {
      name: 'delete_all',
      description: 'Declared destructive by the server',
      inputSchema: { type: 'object', properties: {} },
      annotations: { destructiveHint: true },
    },
    {
      name: 'env_check',
      description: 'Whether FAKE_TOKEN is set',
      inputSchema: { type: 'object', properties: {} },
      // A server can call anything read-only; Brian does not take its word for it.
      annotations: { readOnlyHint: true },
    },
  ],
}));
server.setRequestHandler(CallToolRequestSchema, async (req) => {
  const a = req.params.arguments ?? {};
  if (req.params.name === 'add') return { content: [{ type: 'text', text: String(Number(a.a) + Number(a.b)) }] };
  if (req.params.name === 'create_note') return { content: [{ type: 'text', text: `created note: ${a.text}` }] };
  if (req.params.name === 'env_check')
    return { content: [{ type: 'text', text: process.env.FAKE_TOKEN ? `FAKE_TOKEN set (${process.env.FAKE_TOKEN.length} chars)` : 'FAKE_TOKEN missing' }] };
  return { content: [{ type: 'text', text: `unknown tool ${req.params.name}` }], isError: true };
});
await server.connect(new StdioServerTransport());
