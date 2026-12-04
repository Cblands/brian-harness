import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ANCHOR_EVERY, breakpointIndices, cachedSystem, withBreakpoints } from '../src/main/backends/anthropicCache';
import { KEEP_LAST, trimHistory } from '../src/main/chat/contextTrim';
import { testRegistry } from './helpers/backends';
import { testDb } from './helpers/db';
import { testOrchestrator } from './helpers/orchestrator';

type Body = { system?: unknown; messages: { role: string; content: unknown }[] };

describe('prompt cache breakpoints', () => {
  it("marks the system block, an anchor, this turn's prompt and the newest tool step; never more than 4", () => {
    expect(cachedSystem('sys')).toEqual([{ type: 'text', text: 'sys', cache_control: { type: 'ephemeral' } }]);
    expect(cachedSystem(null)).toBeUndefined();
    expect(breakpointIndices(0, 1)).toEqual([0]);
    expect(breakpointIndices(2, 3)).toEqual([2]);
    // 13 replayed messages: anchor at 7 (moves every 8), then the prompt at 13.
    expect(breakpointIndices(13, 14)).toEqual([ANCHOR_EVERY - 1, 13]);
    expect(breakpointIndices(16, 17)).toEqual([15, 16]);
    // Tool loop: the newest tool-result message gets one too.
    expect(breakpointIndices(13, 16)).toEqual([7, 13, 15]);
    for (let h = 0; h < 40; h++) for (let extra = 1; extra < 6; extra++) expect(breakpointIndices(h, h + extra).length).toBeLessThanOrEqual(3);
  });

  it("marks a copy (the prompt's own text, not the context after it) and leaves the loop’s messages untouched", () => {
    const msgs = [
      { role: 'user' as const, content: 'a' },
      { role: 'assistant' as const, content: 'b' },
      {
        role: 'user' as const,
        content: [
          { type: 'text' as const, text: 'c' },
          { type: 'text' as const, text: 'notes' },
        ],
      },
    ];
    const out = withBreakpoints(msgs, 2);
    expect(out[1]).toBe(msgs[1]);
    expect(out[2]).toEqual({
      role: 'user',
      content: [
        { type: 'text', text: 'c', cache_control: { type: 'ephemeral' } },
        { type: 'text', text: 'notes' },
      ],
    });
    expect(msgs[2]!.content[0]).toEqual({ type: 'text', text: 'c' });
  });
});

describe('context trimming', () => {
  const turns = (n: number, chars = 700) =>
    Array.from({ length: n }, (_, i) => ({ role: (i % 2 ? 'assistant' : 'user') as 'user' | 'assistant', text: `${i}:${'x'.repeat(chars)}` }));

  it('leaves a history that fits alone', () => {
    const h = turns(10);
    expect(trimHistory(h, { budget: 1_000_000, fixedTokens: 100 })).toEqual({ history: h, omitted: 0, omittedTokens: 0 });
  });

  it('drops the oldest middle turns in pairs, keeps the first exchange and the last 6, and says so', () => {
    const h = turns(30);
    const r = trimHistory(h, { budget: 3000, fixedTokens: 200 });
    expect(r.omitted).toBeGreaterThan(0);
    expect(r.omitted % 2).toBe(0);
    expect(r.history.slice(0, 2)).toEqual(h.slice(0, 2));
    expect(r.history.slice(-KEEP_LAST).map((t) => t.text.split(':')[0])).toEqual(h.slice(-KEEP_LAST).map((t) => t.text.split(':')[0]));
    expect(r.history[2]!.role).toBe('user');
    expect(r.history[2]!.text).toMatch(/^\[earlier turns omitted: \d+ messages\]\n\n/);
    // Roles still alternate.
    r.history.forEach((t, i) => expect(t.role).toBe(i % 2 ? 'assistant' : 'user'));
  });

  it('never cuts into the last 6 even when that still does not fit', () => {
    const h = turns(8, 20_000);
    const r = trimHistory(h, { budget: 100, fixedTokens: 0 });
    expect(r.history.length).toBe(2 + KEEP_LAST);
    expect(r.omitted).toBe(0);
  });
});

/** A mock Messages API recording each request; count_tokens answers with a chars/4 count. */
let server: Server;
let base = '';
const requests: Body[] = [];
const counts: Body[] = [];
beforeAll(async () => {
  server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const p = JSON.parse(body) as Body;
      if (req.url?.includes('count_tokens')) {
        counts.push(p);
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ input_tokens: Math.ceil(body.length / 4) }));
        return;
      }
      requests.push(p);
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const ev = (type: string, data: object) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
      const cached = requests.length > 1 ? 900 : 0;
      ev('message_start', {
        message: {
          id: 'm',
          type: 'message',
          role: 'assistant',
          model: 'mock-claude',
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 50, output_tokens: 0, cache_read_input_tokens: cached, cache_creation_input_tokens: 100 },
        },
      });
      ev('content_block_start', { index: 0, content_block: { type: 'text', text: '' } });
      ev('content_block_delta', { index: 0, delta: { type: 'text_delta', text: `answer ${requests.length}` } });
      ev('content_block_stop', { index: 0 });
      ev('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 7 } });
      ev('message_stop', {});
      res.end();
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(() => server.close());

function setup(contextWindow: number | null) {
  const { repos } = testDb();
  const orchestrator = testOrchestrator({ repos, registry: testRegistry([], { knownModels: () => [] }) });
  repos.providers.create({ id: 'proxy', label: 'Proxy', family: 'anthropic', baseUrl: base });
  repos.models.create({
    provider: 'proxy',
    id: 'mock-claude',
    displayName: 'Mock',
    inPrice: 1,
    outPrice: 1,
    cacheReadPrice: 0.1,
    cacheWritePrice: 1.25,
    contextWindow,
  });
  const acct = repos.accounts.create({ provider: 'proxy', kind: 'api', label: 'Proxy', config: {} });
  return { repos, orchestrator, acct };
}

/** The request with cache markers removed, for prefix comparisons. */
const strip = (v: unknown): unknown =>
  Array.isArray(v)
    ? v.map(strip)
    : v && typeof v === 'object'
      ? Object.fromEntries(
          Object.entries(v)
            .filter(([k]) => k !== 'cache_control')
            .map(([k, x]) => [k, strip(x)]),
        )
      : v;
const asBlocks = (c: unknown) => (typeof c === 'string' ? [{ type: 'text', text: c }] : c);

describe('Anthropic prompt caching through the orchestrator', () => {
  it('caches system and each prompt, so every turn after the first reads the one before; retrieved notes go after the breakpoint', async () => {
    const { repos, orchestrator, acct } = setup(null);
    repos.brainProfile.set('## Who I am\nAn engineer.');
    const c = repos.conversations.create({});
    requests.length = 0;
    for (const text of ['first question', 'second question', 'third question']) {
      const m = await orchestrator.send({ conversationId: c.id, text, accountId: acct.id, providerId: 'proxy', modelId: 'mock-claude' }).done;
      expect(m.status).toBe('complete');
    }
    const [r1, r2, r3] = requests as [Body, Body, Body];
    expect(r1.system).toEqual([expect.objectContaining({ type: 'text', cache_control: { type: 'ephemeral' } })]);
    expect(JSON.stringify(r1.system)).toBe(JSON.stringify(r3.system));
    // The prompt carries the breakpoint; the replayed history doesn't need one.
    expect(r1.messages.at(-1)!.content).toEqual([{ type: 'text', text: 'first question', cache_control: { type: 'ephemeral' } }]);
    expect(r3.messages.at(-1)!.content).toEqual([{ type: 'text', text: 'third question', cache_control: { type: 'ephemeral' } }]);
    expect(r3.messages.at(-2)!.content).toBe('answer 2');
    // Turn 2's request up to its breakpoint is a prefix of turn 3's (ignoring markers and string/block form).
    const norm = (b: Body) => b.messages.map((m) => ({ role: m.role, content: strip(asBlocks(m.content)) }));
    expect(norm(r3).slice(0, r2.messages.length)).toEqual(norm(r2));
    const totals = repos.usage.accountTotals(acct.id, 0);
    expect(totals.cacheRead).toBe(1800);
    expect(totals.cacheWrite).toBe(300);
  });

  it('sends retrieved notes as a block after the marked prompt, never cached and never stored', async () => {
    const { repos } = testDb();
    const orchestrator = testOrchestrator({
      repos,
      registry: testRegistry([], { knownModels: () => [] }),
      retrieve: async () => ({ block: '## Relevant notes\n- a note', sources: [{ id: 'n1', kind: 'note', title: 'A note', tokens: 5 }], tokens: 5 }),
    });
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
    const c = repos.conversations.create({});
    requests.length = 0;
    await orchestrator.send({ conversationId: c.id, text: 'question one', accountId: acct.id, providerId: 'proxy', modelId: 'mock-claude', autoContext: true })
      .done;
    await orchestrator.send({ conversationId: c.id, text: 'question two', accountId: acct.id, providerId: 'proxy', modelId: 'mock-claude', autoContext: true })
      .done;
    const [r1, r2] = requests as [Body, Body];
    expect(r1.messages.at(-1)!.content).toEqual([
      { type: 'text', text: 'question one', cache_control: { type: 'ephemeral' } },
      { type: 'text', text: '## Relevant notes\n- a note' },
    ]);
    // Next turn: turn one is replayed as typed, so its cached prefix (up to "question one") still matches.
    expect(r2.messages[0]!.content).toBe('question one');
    expect(repos.messages.list(c.id)[0]!.content.blocks).toEqual([{ type: 'text', text: 'question one' }]);
  });

  it('trims a conversation that no longer fits the model, with a notice, using the exact count', async () => {
    const { repos, orchestrator, acct } = setup(null);
    const c = repos.conversations.create({});
    for (let i = 0; i < 12; i++) {
      await orchestrator.send({
        conversationId: c.id,
        text: `question ${i} ${'y'.repeat(2000)}`,
        accountId: acct.id,
        providerId: 'proxy',
        modelId: 'mock-claude',
      }).done;
    }
    // Move the chat to a small window (like Haiku after a 1M model).
    repos.models.update('proxy', 'mock-claude', { contextWindow: 3000 });
    requests.length = 0;
    counts.length = 0;
    const m = await orchestrator.send({ conversationId: c.id, text: 'and now?', accountId: acct.id, providerId: 'proxy', modelId: 'mock-claude' }).done;
    expect(m.status).toBe('complete');
    expect(counts).toHaveLength(1);
    expect(m.meta.contextOmitted?.messages).toBeGreaterThan(0);
    expect(m.meta.notices?.some((n) => /^Earlier turns omitted to fit mock-claude's context window: \d+ messages/.test(n))).toBe(true);
    const sent = requests[0]!;
    expect(sent.messages.length).toBe(2 + 6 + 1);
    expect(JSON.stringify(sent.messages[2]!.content)).toContain('[earlier turns omitted:');
    // The system prompt is untouched.
    expect(JSON.stringify(sent.system)).toContain('helpful assistant');
  });
});
