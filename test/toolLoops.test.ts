import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Proposals } from '../src/main/autonomy/proposals';
import { AgentRunner } from '../src/main/agents/runner';
import { Jobs } from '../src/main/jobs/jobs';
import { registerBuiltins } from '../src/main/tools/builtins';
import { ToolRegistry } from '../src/main/tools/registry';
import { testRegistry } from './helpers/backends';
import { testDb } from './helpers/db';
import { testOrchestrator } from './helpers/orchestrator';
import { yes } from './helpers/confirm';

/** A tiny Anthropic Messages API: first asks for one tool, then answers from the tool result. */
let server: Server;
let base = '';
const requests: { tools?: unknown[]; messages: { role: string; content: unknown }[] }[] = [];
beforeAll(async () => {
  server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const p = JSON.parse(body) as { tools?: { name: string }[]; messages: { role: string; content: unknown }[] };
      requests.push(p);
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const ev = (type: string, data: object) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
      const last = p.messages.at(-1)!;
      const lastText =
        typeof last.content === 'string'
          ? last.content
          : (last.content as { type: string; text?: string }[]).map((b) => (b.type === 'text' ? (b.text ?? '') : '')).join('\n');
      const toolResult = Array.isArray(last.content) ? (last.content as { type: string; content: string }[]).find((b) => b.type === 'tool_result') : undefined;
      ev('message_start', {
        message: {
          id: 'm',
          type: 'message',
          role: 'assistant',
          model: 'mock-claude',
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 50, output_tokens: 0 },
        },
      });
      if (!toolResult && p.tools?.length) {
        const name = lastText.includes('save') ? 'brain_put' : 'brain_search';
        const input = name === 'brain_put' ? { kind: 'note', title: 'Deploys', body: 'Tuesdays.' } : { query: 'kafka' };
        ev('content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
        ev('content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'Let me look.' } });
        ev('content_block_stop', { index: 0 });
        ev('content_block_start', { index: 1, content_block: { type: 'tool_use', id: 'tu_1', name, input: {} } });
        ev('content_block_delta', { index: 1, delta: { type: 'input_json_delta', partial_json: JSON.stringify(input) } });
        ev('content_block_stop', { index: 1 });
        ev('message_delta', { delta: { stop_reason: 'tool_use', stop_sequence: null }, usage: { output_tokens: 10 } });
      } else {
        const text = toolResult ? `Tool said: ${toolResult.content.split('\n')[0]}` : 'No tools.';
        ev('content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
        ev('content_block_delta', { index: 0, delta: { type: 'text_delta', text } });
        ev('content_block_stop', { index: 0 });
        ev('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 7 } });
      }
      ev('message_stop', {});
      res.end();
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(() => server.close());

function setup() {
  const { db, repos, tracker } = testDb();
  const jobs = new Jobs(repos, () => {});
  const proposals = new Proposals({ confirm: yes, repos, jobs, tracker, onChanged: () => {} });
  const tools = new ToolRegistry({ tracker });
  tools.attachProposals(proposals);
  registerBuiltins(tools, { repos, db, gh: { prDiff: async () => '', unresolvedThreads: async () => [] } });
  const registry = testRegistry([], { knownModels: () => [] });
  const orchestrator = testOrchestrator({ repos, registry, tracker, tools: { registry: tools, bridge: null } });
  repos.providers.create({ id: 'proxy', label: 'Proxy', family: 'anthropic', baseUrl: base });
  repos.models.create({
    provider: 'proxy',
    id: 'mock-claude',
    displayName: 'Mock',
    inPrice: 1,
    outPrice: 1,
    cacheReadPrice: null,
    cacheWritePrice: null,
    contextWindow: null,
  });
  const acct = repos.accounts.create({ provider: 'proxy', kind: 'api', label: 'Proxy', config: {} });
  return { db, repos, orchestrator, acct, jobs, tracker };
}

describe('Anthropic API tool loop', () => {
  it('runs the tool in-process, sends the result back, and stores text, call and result in order', async () => {
    const { repos, orchestrator, acct } = setup();
    repos.brainNotes.create({ kind: 'note', title: 'Kafka lag runbook', body: 'Restart orders-consumer.', sourceRef: null });
    const c = repos.conversations.create({});
    requests.length = 0;
    const m = await orchestrator.send({
      conversationId: c.id,
      text: 'search kafka',
      accountId: acct.id,
      providerId: 'proxy',
      modelId: 'mock-claude',
      tools: ['brain_search'],
    }).done;
    expect(m.status).toBe('complete');
    expect(m.content.blocks.map((b) => b.type)).toEqual(['text', 'tool_use', 'tool_result', 'text']);
    expect(m.content.blocks[3]).toEqual({
      type: 'text',
      text: '\n\nTool said: - ' + (m.content.blocks[2] as { output: string }).output.split('\n')[0]!.slice(2),
    });
    expect(requests).toHaveLength(2);
    expect((requests[0]!.tools as { name: string }[]).map((t) => t.name)).toEqual(['brain_search']);
    expect(requests[1]!.messages.at(-1)!.content).toEqual([expect.objectContaining({ type: 'tool_result', tool_use_id: 'tu_1', is_error: false })]);
    expect(m.meta.tools).toEqual(['brain_search']);
    // Usage adds up both steps.
    expect(repos.usage.accountTotals(acct.id, 0)).toMatchObject({ input: 100, output: 17 });
    // A later turn replays the tool step as text.
    requests.length = 0;
    await orchestrator.send({ conversationId: c.id, text: 'thanks', accountId: acct.id, providerId: 'proxy', modelId: 'mock-claude' }).done;
    expect(JSON.stringify(requests[0]!.messages)).toContain('[Called tool brain_search with {\\"query\\":\\"kafka\\"}]');
  });

  // The backend reports what the turn has used before each step's tools run, so a run's cost limit acts between steps.
  it('a run with a cost limit is refused its tools once the turn has cost that much, and usage is still recorded once', async () => {
    const { repos, orchestrator, acct } = setup();
    const c = repos.conversations.create({});
    requests.length = 0;
    // The first model call uses 50 tokens in and 10 out, at $1 per million: more than this run may spend.
    const budget = { maxCalls: 10, used: 0, deadline: null, maxCostUsd: 0.00001, costUsd: 0 };
    const m = await orchestrator.send({
      conversationId: c.id,
      text: 'search kafka',
      accountId: acct.id,
      providerId: 'proxy',
      modelId: 'mock-claude',
      tools: ['brain_search'],
      toolCtx: { source: 'agent', agentId: null, runId: 'run-1', trusted: false, budget },
    }).done;
    expect(m.status).toBe('complete');
    const result = m.content.blocks.find((b) => b.type === 'tool_result') as { output: string; isError: boolean };
    expect(result).toMatchObject({ isError: true, output: expect.stringMatching(/^Cost budget used up \(\$0\.00\)/) });
    expect(budget.used).toBe(0);
    expect(budget.costUsd).toBeCloseTo(0.000117);
    expect(repos.usage.accountTotals(acct.id, 0)).toMatchObject({ input: 100, output: 17 });
  });

  it('remembers tools per conversation and records unknown ones as a notice on the turn', async () => {
    const { repos, orchestrator, acct } = setup();
    const c = repos.conversations.create({});
    expect(repos.conversations.update(c.id, { tools: ['brain_search', 'gone__tool'] }).tools).toEqual(['brain_search', 'gone__tool']);
    const m = await orchestrator.send({
      conversationId: c.id,
      text: 'hello',
      accountId: acct.id,
      providerId: 'proxy',
      modelId: 'mock-claude',
      tools: repos.conversations.get(c.id)!.tools,
    }).done;
    expect(m.meta.tools).toEqual(['brain_search']);
    expect(m.meta.notices).toEqual(['Unavailable tools skipped: gone__tool']);
  });

  it('an agent calling a write tool at Propose yields a proposal, not an action', async () => {
    const { repos, orchestrator, acct, jobs, tracker } = setup();
    repos.autonomy.set('brain.write', 'propose');
    const runner = new AgentRunner({ repos, orchestrator, jobs, tracker, onChanged: () => {} });
    const agent = repos.agents.create({
      name: 'Saver',
      enabled: true,
      trigger: { kind: 'manual' },
      prompt: 'Please save a note.',
      personaId: null,
      providerId: 'proxy',
      accountId: acct.id,
      modelId: 'mock-claude',
      tools: ['brain_put'],
      skills: [],
      trusted: true,
      action: 'turn',
    });
    const run = await runner.run(agent.id, { kind: 'manual' })!.done;
    expect(run.status).toBe('done');
    expect(repos.brainNotes.search('Tuesdays')).toHaveLength(0);
    expect(repos.proposals.list()).toEqual([
      expect.objectContaining({ taskKind: 'brain.write', status: 'proposed', actor: 'agent', agentId: agent.id, sourceKind: 'agent', sourceId: run.id }),
    ]);
    const msg = repos.messages.get(run.messageId!)!;
    expect((msg.content.blocks.find((b) => b.type === 'tool_result') as { output: string }).output).toMatch(/Not done yet: proposed/);
  });
});
