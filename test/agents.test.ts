import { describe, expect, it } from 'vitest';
import type { StreamEvent } from '@shared/types';
import type { BrianEvent } from '@shared/agents';
import { filterMatches } from '@shared/agents';
import { AgentRunner, MAX_QUEUED_RUNS, buildAgentPrompt } from '../src/main/agents/runner';
import { AgentScheduler, seedAgents, validateTrigger } from '../src/main/agents/scheduler';
import type { TurnRequest } from '../src/main/backends/types';
import { EventBus } from '../src/main/agents/events';
import { AgentRunsSource, Inbox } from '../src/main/inbox/inbox';
import { Jobs } from '../src/main/jobs/jobs';
import { FakeBackend } from './helpers/backends';
import { eventCount, testDb } from './helpers/db';
import { testOrchestrator } from './helpers/orchestrator';

class Scripted extends FakeBackend {
  reply = 'All quiet.\n\n```brian-agent\n{"needs_attention": true, "summary": "2 PRs need you"}\n```';
  hang = false;
  override async *script(_req: TurnRequest, signal: AbortSignal): AsyncIterable<StreamEvent> {
    if (this.hang) {
      await new Promise<void>((r) => signal.addEventListener('abort', () => r(), { once: true }));
      yield { type: 'error', kind: 'aborted', message: 'Aborted' };
      return;
    }
    yield { type: 'text_delta', text: this.reply };
    yield { type: 'usage', usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, reportedCostUsd: 0.001 } };
    yield { type: 'done', servedModel: 'claude-haiku-4-5' };
  }
}

function setup() {
  const { db, repos, tracker } = testDb();
  const backend = new Scripted('claude-cli');
  const orchestrator = testOrchestrator({ repos, backends: [backend], tracker });
  const jobs = new Jobs(repos, () => {});
  const reviews: string[] = [];
  const runner = new AgentRunner({
    repos,
    orchestrator,
    jobs,
    tracker,
    startPrReview: (prId) => {
      reviews.push(prId);
      const review = { id: 'rv1', status: 'done', errorText: null, accountId: null, modelId: null } as never;
      return { review, done: Promise.resolve(review) };
    },
    onChanged: () => {},
  });
  const bus = new EventBus();
  const scheduler = new AgentScheduler({ repos, runner, bus, onChanged: () => {} });
  repos.accounts.create({ provider: 'anthropic', kind: 'cli', label: 'Max', config: { configDir: null } });
  const count = (k: string) => eventCount(db, k);
  return { db, repos, backend, runner, jobs, bus, scheduler, reviews, count };
}

const base = {
  enabled: true,
  prompt: 'Check my PRs.',
  personaId: null,
  providerId: 'anthropic',
  accountId: null,
  modelId: 'claude-haiku-4-5',
  tools: [],
  skills: [],
  trusted: false,
  action: 'turn' as const,
};

const event = (over: Partial<BrianEvent['payload']> = {}, key = 'o/r#5|pr_review_requested|x'): BrianEvent => ({
  name: 'pr.review_requested',
  at: Date.now(),
  key,
  title: 'Review requested: o/r#5',
  payload: {
    prId: 'o/r#5',
    repo: 'o/r',
    number: 5,
    prTitle: 'Pay guard',
    url: 'https://github.com/o/r/pull/5',
    author: 'bob',
    labels: ['payments'],
    direct: true,
    ...over,
  },
});

describe('agent prompt and tail', () => {
  it('renders the event as Markdown and asks for the brian-agent block', () => {
    const p = buildAgentPrompt({ name: 'A', prompt: 'Do the thing.' }, { kind: 'event', event: event() }, null);
    expect(p).toContain('Do the thing.');
    expect(p).toContain('### Event: `pr.review_requested`');
    expect(p).toContain('- PR: [o/r#5](https://github.com/o/r/pull/5) — Pay guard');
    expect(p).toContain('- Requested: from me directly');
    expect(p).toContain('```brian-agent');
  });

  it('filters by repo glob, author and label', () => {
    expect(filterMatches({ repos: ['o/*'], authors: ['BOB'], labels: ['payments'] }, event())).toBe(true);
    expect(filterMatches({ repos: ['acme/*'] }, event())).toBe(false);
    expect(filterMatches({ authors: ['alice'] }, event())).toBe(false);
    expect(filterMatches({ labels: ['infra'] }, event())).toBe(false);
  });

  it('validates cron expressions and time zones', () => {
    expect(() => validateTrigger({ kind: 'cron', expr: '* * * * *', tz: null })).not.toThrow();
    expect(() => validateTrigger({ kind: 'cron', expr: '99 * * * *', tz: null })).toThrow(/Invalid cron/);
    expect(() => validateTrigger({ kind: 'cron', expr: '* * * * *', tz: 'Mars/Olympus' })).toThrow(/Unknown time zone/);
  });
});

describe('agent runs', () => {
  it('a manual run is one turn in the agent conversation; flagged runs reach the inbox until resolved', async () => {
    const { repos, runner, backend, count } = setup();
    const a = repos.agents.create({ ...base, name: 'Digest', trigger: { kind: 'manual' } });
    const r = await runner.run(a.id, { kind: 'manual' })!.done;
    expect(r).toMatchObject({ status: 'done', needsAttention: true, summary: '2 PRs need you' });
    const agent = repos.agents.get(a.id)!;
    expect(repos.conversations.get(agent.conversationId!)!.title).toBe('Agent: Digest');
    const msgs = repos.messages.list(agent.conversationId!);
    expect(msgs.map((m) => m.role)).toEqual(['user', 'assistant']);
    expect(msgs[0]!.meta.origin).toEqual({ kind: 'agent', agentId: a.id, runId: r.id });
    expect(backend.prompts[0]).toContain('Started by hand');
    expect(count('agent_run')).toBe(1);
    expect(repos.processes.get(r.id)).toMatchObject({ kind: 'agent_run', status: 'completed' });

    const inbox = new Inbox([new AgentRunsSource(repos)], () => {});
    expect(inbox.list()).toMatchObject([
      { id: `agent_run:${r.id}`, title: 'Digest: 2 PRs need you', tier: 'attention', target: { view: 'chat', conversationId: agent.conversationId } },
    ]);
    inbox.resolve(`agent_run:${r.id}`);
    expect(inbox.count()).toBe(0);
  });

  it('a cron agent (every second) runs 3 times into one conversation, one reply per run', async () => {
    const { repos, scheduler, count } = setup();
    const a = repos.agents.create({ ...base, name: 'Tick', trigger: { kind: 'cron', expr: '* * * * * *', tz: null } });
    scheduler.start();
    expect(repos.agents.get(a.id)!.nextRunAt).toBeGreaterThan(Date.now() - 1000);
    await expect
      .poll(() => repos.agentRuns.list({ agentId: a.id }).filter((r) => r.status === 'done').length, { timeout: 6000, interval: 100 })
      .toBeGreaterThanOrEqual(3);
    scheduler.stop();
    await new Promise((r) => setTimeout(r, 300));
    const runs = repos.agentRuns.list({ agentId: a.id });
    const convo = repos.agents.get(a.id)!.conversationId!;
    expect(new Set(runs.map((r) => r.conversationId))).toEqual(new Set([convo]));
    expect(repos.messages.list(convo).filter((m) => m.role === 'assistant' && m.status === 'complete').length).toBe(runs.length);
    expect(count('agent_run')).toBe(runs.length);
  }, 10_000);

  it('a cron tick that comes while the last run is still going starts nothing; the next one after it ends does', async () => {
    const { repos, scheduler, backend, jobs } = setup();
    backend.hang = true;
    const a = repos.agents.create({ ...base, name: 'Slow tick', trigger: { kind: 'cron', expr: '* * * * * *', tz: null } });
    const runs = () => repos.agentRuns.list({ agentId: a.id });
    scheduler.start();
    await expect.poll(() => backend.prompts.length, { timeout: 4000, interval: 50 }).toBe(1);
    // Each tick stores the time of the one after it, so a later value is a tick that came during the run.
    const seen = new Set<number>();
    await expect.poll(() => seen.add(repos.agents.get(a.id)!.nextRunAt!).size, { timeout: 6000, interval: 50 }).toBeGreaterThanOrEqual(2);
    expect(runs()).toHaveLength(1);
    backend.hang = false;
    jobs.cancel(runs()[0]!.id);
    await expect.poll(() => runs().some((r) => r.status === 'done'), { timeout: 4000, interval: 50 }).toBe(true);
    scheduler.stop();
    expect(runs().find((r) => r.status !== 'done')).toMatchObject({ status: 'stopped' });
  }, 15_000);

  it('event agents fire on matching bus events once per event; pr_review agents start the review job', async () => {
    const { repos, scheduler, bus, reviews, runner } = setup();
    const matching = repos.agents.create({
      ...base,
      name: 'Pay reviews',
      trigger: { kind: 'event', event: 'pr.review_requested', filter: { repos: ['o/*'], labels: ['payments'] } },
      action: 'pr_review',
    });
    const other = repos.agents.create({ ...base, name: 'Infra only', trigger: { kind: 'event', event: 'pr.review_requested', filter: { labels: ['infra'] } } });
    const off = repos.agents.create({ ...base, enabled: false, name: 'Off', trigger: { kind: 'event', event: 'pr.review_requested', filter: {} } });
    scheduler.start();
    bus.emit(event());
    bus.emit(event()); // same key: ignored
    await expect.poll(() => repos.agentRuns.list({ agentId: matching.id })[0]?.status).toBe('done');
    expect(reviews).toEqual(['o/r#5']);
    expect(repos.agentRuns.list({ agentId: matching.id })).toHaveLength(1);
    expect(repos.agentRuns.list({ agentId: other.id })).toHaveLength(0);
    expect(repos.agentRuns.list({ agentId: off.id })).toHaveLength(0);
    // A pr_review agent without a PR in its trigger fails clearly.
    const manual = await runner.run(matching.id, { kind: 'manual' })!.done;
    expect(manual).toMatchObject({ status: 'error', errorText: expect.stringMatching(/no PR/) });
    scheduler.stop();
  });

  it('a burst of events queues a bounded number of runs for one agent', async () => {
    const { repos, runner, backend, jobs } = setup();
    backend.hang = true;
    const a = repos.agents.create({ ...base, name: 'Noisy', trigger: { kind: 'event', event: 'pr.review_requested', filter: {} } });
    const started = Array.from({ length: MAX_QUEUED_RUNS + 15 }, (_, i) =>
      runner.run(a.id, { kind: 'event', event: event({}, `o/r#${i}|pr_review_requested|x`) }),
    );
    expect(started.filter(Boolean)).toHaveLength(MAX_QUEUED_RUNS);
    expect(repos.agentRuns.list({ agentId: a.id, limit: 100 })).toHaveLength(MAX_QUEUED_RUNS);
    // An event that was not queued is not recorded as handled: it can run when it is seen again.
    expect(repos.agentRuns.hasEventRun(a.id, `o/r#${MAX_QUEUED_RUNS + 3}|pr_review_requested|x`)).toBe(false);
    // Another agent has its own queue.
    const b = repos.agents.create({ ...base, name: 'Quiet', trigger: { kind: 'manual' } });
    expect(runner.run(b.id, { kind: 'manual' })).not.toBeNull();
    // As runs finish, there is room again.
    await expect.poll(() => backend.prompts.length).toBeGreaterThan(0);
    backend.hang = false;
    for (const r of repos.agentRuns.list({ agentId: a.id, limit: 100 })) jobs.cancel(r.id);
    await Promise.all(started.map((s) => s?.done));
    expect(runner.run(a.id, { kind: 'event', event: event({}, 'o/r#900|pr_review_requested|x') })).not.toBeNull();
  }, 20_000);

  it('Stop from Processes aborts the running turn', async () => {
    const { repos, runner, jobs, backend } = setup();
    backend.hang = true;
    const a = repos.agents.create({ ...base, name: 'Slow', trigger: { kind: 'manual' } });
    const started = runner.run(a.id, { kind: 'manual' })!;
    await expect.poll(() => backend.prompts.length).toBe(1);
    expect(jobs.cancel(started.run.id)).toBe(true);
    const r = await started.done;
    expect(r.status).toBe('stopped');
    expect(repos.processes.get(r.id)!.status).toBe('stopped');
  });

  it('seeds the two disabled examples once; deleting one sticks', () => {
    const { repos } = setup();
    seedAgents(repos);
    const seeded = repos.agents.list();
    expect(seeded.map((a) => [a.name, a.enabled, a.trigger.kind, a.action])).toEqual([
      ['Morning PR digest', false, 'cron', 'turn'],
      ['Review PRs requested of me', false, 'event', 'pr_review'],
    ]);
    repos.agents.delete(seeded[0]!.id);
    seedAgents(repos);
    expect(repos.agents.list()).toHaveLength(1);
  });
});
