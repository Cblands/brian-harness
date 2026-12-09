import { existsSync, mkdtempSync, readFileSync, statSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { Proposals } from '../src/main/autonomy/proposals';
import { Jobs } from '../src/main/jobs/jobs';
import { McpBridge } from '../src/main/mcp/bridge';
import { registerBuiltins } from '../src/main/tools/builtins';
import { ToolRegistry } from '../src/main/tools/registry';
import { eventCount, testDb } from './helpers/db';
import { yes } from './helpers/confirm';

function setup() {
  const { db, repos, tracker } = testDb();
  const proposals = new Proposals({ confirm: yes, repos, jobs: new Jobs(repos, () => {}), tracker, onChanged: () => {} });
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

  it('a write from a pipeline stage is held to the stage’s own limit, below the task kind’s level', async () => {
    const { reg, repos } = setup();
    repos.autonomy.set('brain.write', 'act_and_report');
    const put = { kind: 'note', title: 'From a stage', body: 'Stage text.' };
    const stage = { source: 'agent' as const, conversationId: null, runId: 'stage-run-1', trusted: false };
    // The stage is set to Propose: the note waits, although brain.write alone would have run.
    const held = await reg.call('brain_put', put, { ...stage, cap: 'propose' });
    expect(held.output).toMatch(/Not done yet: proposed/);
    expect(repos.brainNotes.search('Stage text')).toHaveLength(0);
    expect(repos.proposals.list({ status: 'proposed' })[0]).toMatchObject({ taskKind: 'brain.write', cap: 'propose' });
    expect(await reg.call('brain_put', put, { ...stage, cap: 'observe' })).toMatchObject({ isError: true, output: expect.stringMatching(/Not allowed/) });
    // No limit on the stage: the task kind's level decides.
    expect(await reg.call('brain_put', put, { ...stage, cap: null })).toMatchObject({ isError: false, output: expect.stringMatching(/^Saved brain note/) });
  });

  it('gives up on a tool that never answers: at its time limit, or at once when the turn is stopped', async () => {
    const reg = new ToolRegistry();
    const never = { description: 's', inputSchema: z.object({}), readOnly: true, source: 'brian' as const, run: () => new Promise<string>(() => {}) };
    reg.register({ ...never, name: 'slow' });
    reg.register({ ...never, name: 'limited', timeoutMs: 20 });
    expect(await reg.call('limited', {}, chat)).toMatchObject({ isError: true, output: expect.stringMatching(/limited timed out after/) });
    const ac = new AbortController();
    const p = reg.call('slow', {}, { ...chat, signal: ac.signal });
    ac.abort();
    expect(await p).toMatchObject({ isError: true, output: 'Aborted' });
  });
});

describe("Brian's MCP server", () => {
  const open = async (tools: string[], maxCalls?: number) => {
    const { reg, repos } = setup();
    repos.brainNotes.create({ kind: 'note', title: 'Kafka lag runbook', body: 'Restart the consumer group.', sourceRef: null });
    const bridge = new McpBridge({ registry: reg, dir: join(mkdtempSync(join(tmpdir(), 'brian-mcp-')), 'tokens') });
    const session = await bridge.session(chat, tools, maxCalls);
    return { bridge, session };
  };
  const connect = async (launch: { url: string; token: string }) => {
    const client = new Client({ name: 'test', version: '1' });
    await client.connect(new StreamableHTTPClientTransport(new URL(launch.url), { requestInit: { headers: { Authorization: `Bearer ${launch.token}` } } }));
    return client;
  };
  /** One raw request, with the headers a fetch would not let a test set. */
  const raw = (url: string, o: { method?: string; headers?: Record<string, string>; body?: string }) =>
    new Promise<number>((done, fail) => {
      const req = request(
        url,
        { method: o.method ?? 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...o.headers } },
        (res) => {
          res.resume();
          done(res.statusCode ?? 0);
        },
      );
      req.on('error', fail);
      req.end(o.body ?? '{"jsonrpc":"2.0","id":1,"method":"tools/list"}');
    });

  it('lists only the turn’s tools and calls them over HTTP on this Mac; closed sessions are refused', async () => {
    const { bridge, session } = await open(['brain_search']);
    expect(session.launch.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
    const client = await connect(session.launch);
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toEqual(['brain_search']);
    expect(tools[0]!.inputSchema).toMatchObject({ type: 'object' });
    const res = await client.callTool({ name: 'brain_search', arguments: { query: 'kafka' } });
    expect((res.content as { text: string }[])[0]!.text).toContain('Kafka lag runbook');
    const denied = await client.callTool({ name: 'brain_put', arguments: { kind: 'note', title: 'x', body: 'y' } });
    expect(denied.isError).toBe(true);
    expect((denied.content as { text: string }[])[0]!.text).toMatch(/not enabled for this turn/);
    session.close();
    await expect(client.callTool({ name: 'brain_search', arguments: { query: 'kafka' } })).rejects.toThrow();
    await client.close().catch(() => {});
    bridge.stop();
  }, 20_000);

  it('stops a turn’s tool calls at the limit it was opened with', async () => {
    const { bridge, session } = await open(['brain_search'], 2);
    const client = await connect(session.launch);
    const call = async () =>
      (await client.callTool({ name: 'brain_search', arguments: { query: 'kafka' } })) as { isError?: boolean; content: { text: string }[] };
    expect((await call()).content[0]!.text).toContain('Kafka lag runbook');
    expect((await call()).isError).toBeFalsy();
    const third = await call();
    expect(third.isError).toBe(true);
    expect(third.content[0]!.text).toBe('Tool call limit (2) reached for this turn; answer with what you have.');
    // Listing the tools and asking for one that is off do not use the turn's calls up.
    expect((await client.listTools()).tools).toHaveLength(1);
    await client.close().catch(() => {});
    bridge.stop();
  }, 20_000);

  it('hands a CLI the token in a file only its owner can read, in the format Claude Code loads', async () => {
    const { bridge, session } = await open(['brain_search']);
    const { configFile, token, url } = session.launch;
    expect(statSync(configFile).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(configFile, 'utf8'))).toEqual({
      mcpServers: { brian: { type: 'http', url, headers: { Authorization: `Bearer ${token}` } } },
    });
    session.close();
    expect(existsSync(configFile)).toBe(false);
    bridge.stop();
  });

  it('a request cut off in its body fails alone: no stray rejection, and the next one is answered', async () => {
    const { bridge, session } = await open(['brain_search']);
    const { url, token } = session.launch;
    const stray: unknown[] = [];
    const onStray = (e: unknown) => stray.push(e);
    process.on('unhandledRejection', onStray);
    try {
      // A CLI that is killed while it sends: the headers and half a body arrive, then the connection drops.
      await new Promise<void>((done) => {
        const req = request(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'content-length': '500', authorization: `Bearer ${token}` },
        });
        req.on('error', () => {});
        req.write('{"jsonrpc":"2.0",', () => setTimeout(() => (req.destroy(), done()), 50));
      });
      await new Promise((r) => setTimeout(r, 100));
      expect(stray).toEqual([]);
      expect(await raw(url, { headers: { authorization: `Bearer ${token}` } })).toBe(200);
    } finally {
      process.off('unhandledRejection', onStray);
      bridge.stop();
    }
  }, 20_000);

  it('a request let in before the turn ended calls no tool after it', async () => {
    const { reg } = setup();
    let ran = 0;
    reg.register({
      name: 'probe',
      description: 'p',
      inputSchema: z.object({}),
      readOnly: true,
      source: 'brian',
      run: async () => `ran ${++ran}`,
    });
    const bridge = new McpBridge({ registry: reg, dir: join(mkdtempSync(join(tmpdir(), 'brian-mcp-')), 'tokens') });
    const session = await bridge.session(chat, ['probe']);
    const body = '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"probe","arguments":{}}}';
    const headers = { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${session.launch.token}` };
    // The headers and half the body arrive while the turn runs; the rest after it ended.
    const status = await new Promise<number>((done, fail) => {
      const req = request(session.launch.url, { method: 'POST', headers: { ...headers, 'content-length': String(body.length) } }, (res) => {
        res.resume();
        done(res.statusCode ?? 0);
      });
      req.on('error', fail);
      req.write(body.slice(0, 20), () =>
        setTimeout(() => {
          session.close();
          req.end(body.slice(20));
        }, 50),
      );
    });
    expect(status).toBe(401);
    expect(ran).toBe(0);
    bridge.stop();
  }, 20_000);

  it('answers only a local client that holds the turn’s token', async () => {
    const { bridge, session } = await open(['brain_search']);
    const { url, token } = session.launch;
    const auth = { authorization: `Bearer ${token}` };
    expect(await raw(url, { headers: auth })).toBe(200);
    expect(await raw(url, { headers: {} })).toBe(401);
    expect(await raw(url, { headers: { authorization: `Bearer ${'0'.repeat(64)}` } })).toBe(401);
    // A web page: the browser names the page a request came from, and a rebound name is not this address.
    expect(await raw(url, { headers: { ...auth, origin: 'https://attacker.example' } })).toBe(403);
    expect(await raw(url, { headers: { ...auth, host: `attacker.example:${new URL(url).port}` } })).toBe(403);
    expect(await raw(url, { headers: { ...auth, host: `localhost:${new URL(url).port}` } })).toBe(403);
    // Nothing but the one endpoint, and nothing but a call.
    expect(await raw(url.replace('/mcp', '/tools'), { headers: auth })).toBe(404);
    expect(await raw(url, { method: 'GET', headers: auth, body: '' })).toBe(405);
    expect(await raw(url, { headers: auth, body: 'not json' })).toBe(400);
    // Another turn's token opens that turn's tools, not this one's.
    const other = await bridge.session(chat, ['brain_put']);
    const client = await connect(other.launch);
    expect((await client.listTools()).tools.map((t) => t.name)).toEqual(['brain_put']);
    await client.close().catch(() => {});
    bridge.stop();
  }, 20_000);
});
