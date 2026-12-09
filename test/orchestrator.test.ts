import { beforeEach, describe, expect, it } from 'vitest';
import type { Account, StreamEvent, TurnEvent } from '@shared/types';
import type { Repos } from '../src/main/db/repos/index';
import type { TurnRequest } from '../src/main/backends/types';
import { orderCandidates } from '../src/main/chat/accountPolicy';
import { DEFAULT_COOLDOWN_MS, Orchestrator } from '../src/main/chat/orchestrator';
import { periodStart } from '../src/main/usage/usage';
import { FakeBackend, testRegistry } from './helpers/backends';
import { testDb } from './helpers/db';

type Script = (req: TurnRequest, signal: AbortSignal) => AsyncIterable<StreamEvent>;

class PerAccount extends FakeBackend {
  readonly scripts = new Map<string, Script>();
  override script(req: TurnRequest, signal: AbortSignal) {
    const s = this.scripts.get(req.account.id) ?? ok(`reply from ${req.account.label}`);
    return s(req, signal);
  }
}

const ok = (text: string, usage = { input: 1000, output: 100, cacheRead: 0, cacheWrite: 0 }, sessionId = 'S-new'): Script =>
  async function* () {
    yield { type: 'session', sessionId };
    yield { type: 'text_delta', text };
    yield { type: 'usage', usage };
    yield { type: 'done', stopReason: 'end_turn' };
  };

const limited = (resetsAt: number | null): Script =>
  async function* () {
    yield { type: 'text_delta', text: 'partial that must be discarded' };
    yield { type: 'rate_limited', resetsAt, message: 'usage limit reached' };
  };

const hang: Script = async function* (_req, signal) {
  yield { type: 'text_delta', text: 'half an ans' };
  await new Promise<void>((r) => signal.addEventListener('abort', () => r(), { once: true }));
  yield { type: 'error', kind: 'aborted', message: 'Aborted' };
};

let repos: Repos;
let claudeCli: PerAccount;
let anthropicApi: PerAccount;
let codexCli: PerAccount;
let events: TurnEvent[];
let notes: { title: string; dedupeKey?: string | null }[];
let orch: Orchestrator;
let now: number;

function addAccount(label: string, kind: 'api' | 'cli', provider: 'anthropic' | 'openai' = 'anthropic'): Account {
  const a = repos.accounts.create({ provider, kind, label, config: {} });
  return a;
}

beforeEach(() => {
  repos = testDb().repos;
  claudeCli = new PerAccount('claude-cli');
  anthropicApi = new PerAccount('anthropic-api');
  codexCli = new PerAccount('codex-cli');
  const registry = testRegistry([claudeCli, anthropicApi, codexCli, new PerAccount('openai-api')]);
  events = [];
  notes = [];
  now = new Date('2026-09-28T12:00:00').getTime();
  const secretIds = new Set<string>();
  orch = new Orchestrator({
    repos,
    registry,
    secrets: { get: (id) => (secretIds.has(id) ? 'sk-test' : null), has: (id) => secretIds.has(id) },
    notifier: {
      notify: (n) => {
        if (repos.notifications.create(n)) notes.push(n);
      },
    },
    emit: (_t, _c, _m, e) => events.push(e),
    now: () => now,
  });
  (globalThis as { __secretIds?: Set<string> }).__secretIds = secretIds;
});

const withKey = (a: Account) => (globalThis as unknown as { __secretIds: Set<string> }).__secretIds.add(a.id);

describe('account policy', () => {
  it('orders preferred, then subscriptions by priority, then API keys; skips ineligible', () => {
    const max1 = addAccount('Max 1', 'cli');
    addAccount('Max 2', 'cli');
    const api = addAccount('API', 'api');
    const noKey = addAccount('API no key', 'api');
    const r = orderCandidates({
      accounts: repos.accounts.list().map((a) => (a.id === max1.id ? { ...a, cooldownUntil: now + 1000 } : a)),
      provider: 'anthropic',
      preferredAccountId: api.id,
      now,
      spend: () => 0,
      hasSecret: (id) => id === api.id,
    });
    expect(r.candidates.map((a) => a.label)).toEqual(['API', 'Max 2']);
    expect(r.skipped.map((s) => [s.accountId, s.reason.split(' ')[0]])).toEqual([
      [max1.id, 'cooldown'],
      [noKey.id, 'no'],
    ]);
  });
});

describe('orchestrator', () => {
  it('serves a turn, records provenance, usage and session', async () => {
    const max = addAccount('Max 1', 'cli');
    const conv = repos.conversations.create({});
    const t = orch.send({ conversationId: conv.id, text: 'Hello there', accountId: null, modelId: 'claude-sonnet-5' });
    const final = await t.done;
    expect(final.status).toBe('complete');
    expect(final.accountId).toBe(max.id);
    expect(final.backendSessionId).toBe('S-new');
    expect(final.content.blocks).toEqual([{ type: 'text', text: 'reply from Max 1' }]);
    expect(final.meta.attempts?.map((a) => a.outcome)).toEqual(['ok']);
    expect(repos.conversations.get(conv.id)!.title).toBe('Hello there');
    const spend = repos.usage.spendSince(max.id, 0);
    expect(spend).toBeCloseTo((1000 * 2 + 100 * 10) / 1e6); // estimated at Sonnet 5 prices
    expect(events.at(-1)).toMatchObject({ type: 'final' });
  });

  it('sends the core profile in the system prompt, after the base and before the persona', async () => {
    addAccount('Max 1', 'cli');
    const persona = repos.personas.create('Terse', 'Be terse.');
    const conv = repos.conversations.create({ personaId: persona.id });
    // The seeded template (headings and hints only) costs nothing.
    await orch.send({ conversationId: conv.id, text: 'one', accountId: null, modelId: null }).done;
    expect(claudeCli.calls.at(-1)!.system).not.toContain('About the user');
    repos.brainProfile.set('## Who I am\n<!-- hint -->\nI run the payments service.\n\n## Voice\n<!-- empty -->\n');
    await orch.send({ conversationId: conv.id, text: 'two', accountId: null, modelId: null }).done;
    const system = claudeCli.calls.at(-1)!.system ?? '';
    expect(system).toContain('# About the user\n\n## Who I am\nI run the payments service.');
    expect(system).not.toContain('hint');
    expect(system).not.toContain('## Voice');
    expect(system.indexOf('About the user')).toBeLessThan(system.indexOf('Be terse.'));
  });

  it('fails over on a usage limit, cools the account down, and skips it next turn', async () => {
    const max1 = addAccount('Max 1', 'cli');
    const max2 = addAccount('Max 2', 'cli');
    const resetAt = now + 3_600_000;
    claudeCli.scripts.set(max1.id, limited(resetAt));
    const conv = repos.conversations.create({});
    const final = await orch.send({ conversationId: conv.id, text: 'q1', accountId: max1.id, modelId: null }).done;
    expect(final.status).toBe('complete');
    expect(final.accountId).toBe(max2.id);
    expect(final.content.blocks).toEqual([{ type: 'text', text: 'reply from Max 2' }]);
    expect(final.meta.attempts?.map((a) => [a.accountId, a.outcome])).toEqual([
      [max1.id, 'rate_limited'],
      [max2.id, 'ok'],
    ]);
    expect(events.some((e) => e.type === 'failover')).toBe(true);
    expect(repos.accounts.get(max1.id)!.cooldownUntil).toBe(resetAt);

    claudeCli.scripts.delete(max1.id);
    const second = await orch.send({ conversationId: conv.id, text: 'q2', accountId: max1.id, modelId: null }).done;
    expect(second.accountId).toBe(max2.id);
    expect(second.meta.skipped?.[0]).toMatchObject({ accountId: max1.id });
  });

  it('uses the default cooldown when no reset time is known, then falls back to API keys', async () => {
    const max = addAccount('Max 1', 'cli');
    const api = addAccount('API', 'api');
    withKey(api);
    claudeCli.scripts.set(max.id, limited(null));
    const conv = repos.conversations.create({});
    const final = await orch.send({ conversationId: conv.id, text: 'q', accountId: null, modelId: 'claude-sonnet-5' }).done;
    expect(final.accountId).toBe(api.id);
    expect(repos.accounts.get(max.id)!.cooldownUntil).toBe(now + DEFAULT_COOLDOWN_MS);
    expect(anthropicApi.calls[0]!.secret).toBe('sk-test');
  });

  it('errors with reasons and notifies when every account is exhausted', async () => {
    const max = addAccount('Max 1', 'cli');
    claudeCli.scripts.set(max.id, limited(null));
    const conv = repos.conversations.create({});
    const final = await orch.send({ conversationId: conv.id, text: 'q', accountId: null, modelId: null }).done;
    expect(final.status).toBe('error');
    expect(final.errorText).toContain('Max 1: rate_limited');
    expect(notes.map((n) => n.title)).toContain('All accounts failed for a chat turn');
  });

  it('raises the 80% budget notification exactly once per period, and skips when exceeded', async () => {
    const api = addAccount('API', 'api');
    withKey(api);
    repos.accounts.update(api.id, { budgetUsd: 0.01, budgetPeriod: 'day' });
    // 3000 in + 100 out at Sonnet 5 = $0.007 a turn, 70% of the budget. The row added below takes it to 82%; the next turn passes 100%.
    anthropicApi.scripts.set(api.id, ok('a', { input: 3000, output: 100, cacheRead: 0, cacheWrite: 0 }));
    const conv = repos.conversations.create({});
    await orch.send({ conversationId: conv.id, text: 'q', accountId: api.id, modelId: 'claude-sonnet-5' }).done;
    expect(notes).toHaveLength(0);
    repos.usage.insert({
      messageId: null,
      accountId: api.id,
      modelId: 'claude-sonnet-5',
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      costUsd: 0.0012,
      costSource: 'computed',
      createdAt: now,
    });
    orch.checkBudget(repos.accounts.get(api.id)!);
    orch.checkBudget(repos.accounts.get(api.id)!);
    expect(notes.map((n) => n.dedupeKey)).toEqual([`budget-warn:${api.id}:${periodStart('day', now)}`]);

    await orch.send({ conversationId: conv.id, text: 'q2', accountId: api.id, modelId: 'claude-sonnet-5' }).done;
    expect(notes.map((n) => n.dedupeKey?.split(':')[0])).toEqual(['budget-warn', 'budget-exceeded']);
    const blocked = await orch.send({ conversationId: conv.id, text: 'q3', accountId: api.id, modelId: 'claude-sonnet-5' }).done;
    expect(blocked.status).toBe('error');
    expect(blocked.errorText).toContain('over budget');
  });

  it('aborts, keeps partial text, and frees the conversation', async () => {
    const max = addAccount('Max 1', 'cli');
    claudeCli.scripts.set(max.id, hang);
    const conv = repos.conversations.create({});
    const t = orch.send({ conversationId: conv.id, text: 'q', accountId: null, modelId: null });
    expect(() => orch.send({ conversationId: conv.id, text: 'again', accountId: null, modelId: null })).toThrow(/already running/);
    await new Promise((r) => setTimeout(r, 5));
    orch.abort(t.turnId);
    const final = await t.done;
    expect(final.status).toBe('aborted');
    expect(final.content.blocks).toEqual([{ type: 'text', text: 'half an ans' }]);
    expect(orch.activeTurns()).toHaveLength(0);
  });

  it('resumes the CLI session only when the same account served the previous turn', async () => {
    const max1 = addAccount('Max 1', 'cli');
    const max2 = addAccount('Max 2', 'cli');
    const conv = repos.conversations.create({});
    claudeCli.scripts.set(max1.id, ok('a1', undefined, 'S-max1'));
    await orch.send({ conversationId: conv.id, text: 'q1', accountId: max1.id, modelId: null }).done;
    await orch.send({ conversationId: conv.id, text: 'q2', accountId: max1.id, modelId: null }).done;
    await orch.send({ conversationId: conv.id, text: 'q3', accountId: max2.id, modelId: null }).done;
    await orch.send({ conversationId: conv.id, text: 'q4', accountId: max1.id, modelId: null }).done;
    expect(claudeCli.calls.map((c) => c.resumeSessionId)).toEqual([null, 'S-max1', null, null]);
    // Turn 4 replays everything, including Max 2's answer.
    expect(claudeCli.calls[3]!.history.map((h) => h.text)).toEqual(['q1', 'a1', 'q2', 'a1', 'q3', 'reply from Max 2']);
  });

  it('switches provider per turn with coherent replayed history', async () => {
    addAccount('Max 1', 'cli');
    addAccount('ChatGPT', 'cli', 'openai');
    const conv = repos.conversations.create({});
    await orch.send({ conversationId: conv.id, text: 'q1', accountId: null, modelId: 'claude-sonnet-5' }).done;
    const t2 = await orch.send({ conversationId: conv.id, text: 'q2', accountId: null, modelId: 'gpt-6-sol' }).done;
    expect(t2.content.blocks).toEqual([{ type: 'text', text: 'reply from ChatGPT' }]);
    expect(codexCli.calls[0]!.history).toEqual([
      { role: 'user', text: 'q1' },
      { role: 'assistant', text: 'reply from Max 1' },
    ]);
  });

  it('rejects a model the chosen account cannot serve, before any backend is called', async () => {
    const max = addAccount('Max 1', 'cli');
    const conv = repos.conversations.create({});
    expect(await orch.send({ conversationId: conv.id, text: 'q', accountId: max.id, modelId: 'gpt-6-sol' }).done).toMatchObject({
      status: 'error',
      errorText: expect.stringMatching(/is not served by Max 1/),
    });
    expect([...claudeCli.calls, ...codexCli.calls]).toHaveLength(0);
  });
});
