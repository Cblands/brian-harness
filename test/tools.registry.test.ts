import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { buildSync } from 'esbuild';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { Proposals } from '../src/main/autonomy/proposals';
import { Jobs } from '../src/main/jobs/jobs';
import { McpBridge } from '../src/main/mcp/bridge';
import { registerBuiltins } from '../src/main/tools/builtins';
import { ToolRegistry } from '../src/main/tools/registry';
import { assertPublicUrl, isPrivateAddress, webFetch } from '../src/main/tools/webFetch';
import { eventCount, testDb } from './helpers/db';

function setup() {
  const { db, repos, tracker } = testDb();
  const proposals = new Proposals({ repos, jobs: new Jobs(repos, () => {}), tracker, onChanged: () => {} });
  const reg = new ToolRegistry({ tracker });
  reg.attachProposals(proposals);
  const gh = { prDiff: async () => 'diff --git a/x b/x\n+1\n', unresolvedThreads: async () => [] };
  registerBuiltins(reg, { repos, db, gh });
  const count = (k: string) => eventCount(db, k);
  return { db, repos, reg, proposals, count };
}

const chat = { source: 'chat' as const, conversationId: 'c1' };

describe('tool registry', () => {
  it('lists the built-ins with JSON schemas and marks brain_put as a brain.write', () => {
    const { reg } = setup();
    expect(
      reg
        .list()
        .map((t) => t.name)
        .sort(),
    ).toEqual(['brain_get', 'brain_put', 'brain_search', 'metrics_summary', 'pr_comments', 'pr_diff', 'pr_get', 'prs_list', 'web_fetch']);
    expect(reg.list().find((t) => t.name === 'brain_put')).toMatchObject({ readOnly: false, taskKind: 'brain.write' });
    const [spec] = reg.specs(['brain_search', 'nope']);
    expect(spec).toMatchObject({ name: 'brain_search', inputSchema: { type: 'object', required: ['query'] } });
    expect(reg.specs(['nope'])).toEqual([]);
  });

  it('runs reads, validates input, and tracks mcp_tool_call', async () => {
    const { reg, repos, count } = setup();
    repos.brainNotes.create({ kind: 'review', title: 'Payments review', body: 'The nil guard in pay.go is fine.', sourceRef: null });
    const r = await reg.call('brain_search', { query: 'nil guard' }, chat);
    expect(r.isError).toBe(false);
    expect(r.output).toContain('Payments review');
    expect(await reg.call('brain_search', {}, chat)).toMatchObject({ isError: true, output: expect.stringMatching(/Invalid input/) });
    expect(await reg.call('ghost', {}, chat)).toMatchObject({ isError: true });
    expect(count('mcp_tool_call')).toBe(3);
  });

  it('writes go through proposals: act_and_report runs, propose waits, observe refuses', async () => {
    const { reg, repos } = setup();
    repos.autonomy.set('brain.write', 'act_and_report');
    const put = { kind: 'note', title: 'Deploy day', body: 'Deploys are on Tuesdays.' };
    const ran = await reg.call('brain_put', put, chat);
    expect(ran).toMatchObject({ isError: false, output: expect.stringMatching(/^Saved brain note/) });
    expect(repos.brainNotes.search('Tuesdays')).toHaveLength(1);
    repos.autonomy.set('brain.write', 'propose');
    const waiting = await reg.call('brain_put', { ...put, title: 'Second' }, { source: 'agent', conversationId: null, agentId: 'a1', trusted: true });
    expect(waiting.output).toMatch(/Not done yet: proposed/);
    expect(repos.proposals.list({ status: 'proposed' })[0]).toMatchObject({ taskKind: 'brain.write', actor: 'agent', agentId: 'a1' });
    repos.autonomy.set('brain.write', 'observe');
    expect(await reg.call('brain_put', put, chat)).toMatchObject({ isError: true, output: expect.stringMatching(/Not allowed/) });
  });

  it('times out slow tools', async () => {
    const reg = new ToolRegistry();
    reg.register({ name: 'slow', description: 's', inputSchema: z.object({}), readOnly: true, source: 'brian', run: () => new Promise(() => {}) });
    const ac = new AbortController();
    const p = reg.call('slow', {}, { ...chat, signal: ac.signal });
    ac.abort();
    expect(await p).toMatchObject({ isError: true, output: 'Aborted' });
  });
});

describe('web_fetch', () => {
  it('refuses private and non-http targets', async () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.1.1', '169.254.169.254', '::1', 'fd00::1', '::ffff:127.0.0.1', '100.64.0.1'])
      expect(isPrivateAddress(ip)).toBe(true);
    for (const ip of ['8.8.8.8', '1.1.1.1', '2606:4700::1111']) expect(isPrivateAddress(ip)).toBe(false);
    await expect(assertPublicUrl('file:///etc/passwd')).rejects.toThrow(/Only http/);
    await expect(assertPublicUrl('http://localhost:8080/')).rejects.toThrow(/Private/);
    await expect(assertPublicUrl('http://example.test/', async () => [{ address: '10.0.0.5', family: 4 }] as never)).rejects.toThrow(/Private network/);
  });

  it('extracts readable text, follows safe redirects and refuses a redirect into the private network', async () => {
    const resolve4 = async () => [{ address: '93.184.216.34', family: 4 }] as never;
    const html =
      '<html><head><title>Hello</title></head><body><nav>menu</nav><article><h1>Hello</h1><p>' +
      'Real content here. '.repeat(30) +
      '</p></article></body></html>';
    const fetchImpl = (async (u: URL | string) => {
      const url = String(u);
      if (url.endsWith('/moved')) return new Response(null, { status: 302, headers: { location: 'https://example.com/page' } });
      if (url.endsWith('/evil')) return new Response(null, { status: 302, headers: { location: 'http://127.0.0.1/admin' } });
      return new Response(html, { headers: { 'content-type': 'text/html' } });
    }) as typeof fetch;
    const out = await webFetch('https://example.com/moved', { fetchImpl, resolve: resolve4 });
    expect(out).toContain('# Hello');
    expect(out).toContain('Real content here.');
    await expect(webFetch('https://example.com/evil', { fetchImpl, resolve: resolve4 })).rejects.toThrow(/Private/);
  });
});

describe("Brian's MCP server", () => {
  it('lists only the turn’s tools and calls them through the bridge; closed sessions are refused', async () => {
    const { reg, repos } = setup();
    repos.brainNotes.create({ kind: 'note', title: 'Kafka lag runbook', body: 'Restart the consumer group.', sourceRef: null });
    const dir = mkdtempSync(join(tmpdir(), 'brian-mcp-'));
    const script = join(dir, 'mcp-server.cjs');
    buildSync({
      entryPoints: [resolve(__dirname, '../src/main/mcp/server.ts')],
      bundle: true,
      platform: 'node',
      format: 'cjs',
      outfile: script,
      logLevel: 'silent',
    });
    const bridge = new McpBridge({ registry: reg, dir: join(dir, 'tokens'), serverScript: script, nodeBinary: process.execPath });
    const session = await bridge.session(chat, ['brain_search']);
    expect(session.launch.args).toEqual([script]);
    expect(JSON.stringify(session.launch)).not.toMatch(/[0-9a-f]{64}/); // no token in argv or env
    const client = new Client({ name: 'test', version: '1' });
    await client.connect(
      new StdioClientTransport({ command: session.launch.command, args: session.launch.args, env: { ...session.launch.env, PATH: process.env.PATH ?? '' } }),
    );
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toEqual(['brain_search']);
    const res = await client.callTool({ name: 'brain_search', arguments: { query: 'kafka' } });
    expect((res.content as { text: string }[])[0]!.text).toContain('Kafka lag runbook');
    const denied = await client.callTool({ name: 'brain_put', arguments: { kind: 'note', title: 'x', body: 'y' } });
    expect(denied.isError).toBe(true);
    session.close();
    const after = await client.callTool({ name: 'brain_search', arguments: { query: 'kafka' } });
    expect(after.isError).toBe(true);
    await client.close();
    bridge.stop();
  }, 20_000);
});
