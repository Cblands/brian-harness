import { describe, expect, it } from 'vitest';
import { AgentRunner } from '../src/main/agents/runner';
import { EOD_REPORT_SEED, MORNING_BRIEF_SEED, seedBrainAgents } from '../src/main/brain/agents';
import { Briefs } from '../src/main/brain/briefs';
import { Jobs } from '../src/main/jobs/jobs';
import { FakeBackend, testRegistry } from './helpers/backends';
import { testDb } from './helpers/db';
import { testOrchestrator } from './helpers/orchestrator';

/** Answers with a brief that quotes the first proposal and pipeline lines of the prompt. */
const writer = () =>
  new FakeBackend('anthropic-api', async function* (req) {
    // Each section's rows are wrapped as outside text: the first row is the line after the opening tag.
    const pick = (h: string) => req.prompt.split(`## ${h}\n`)[1]?.split('\n')[1] ?? '';
    yield { type: 'text_delta', text: `## Needs you\n${pick('Proposals waiting for my approval')}\n\n## In flight\n${pick('Pipelines in flight')}` };
    yield { type: 'usage', usage: { input: 100, output: 50, cacheRead: 0, cacheWrite: 0 } };
    yield { type: 'done', stopReason: 'end_turn' };
  });

function setup() {
  const { db, repos, tracker } = testDb();
  const backend = writer();
  const registry = testRegistry([backend], { knownModels: () => [] });
  const notes: { title: string; target?: unknown; tier?: string; sourceKind: string }[] = [];
  const notifier = { notify: (n: { title: string; target?: unknown; tier?: string; sourceKind: string }) => void notes.push(n) };
  const orchestrator = testOrchestrator({ repos, registry, secrets: { get: () => 'k', has: () => true }, notifier, tracker });
  const briefs = new Briefs({
    db,
    repos,
    digests: {
      list: () => [
        {
          scope: 'repo:acme/web',
          kind: 'repo',
          label: 'acme/web',
          content: '- Login flake keeps coming back',
          tokens: 8,
          sourceVersion: 1,
          updatedAt: 1,
          noteId: null,
          stale: false,
          running: false,
        },
      ],
    },
    inboxItems: () => [],
    notifier,
    tracker,
  });
  const runner = new AgentRunner({ repos, orchestrator, jobs: new Jobs(repos, () => {}), tracker, briefs, onChanged: () => {} });
  repos.accounts.create({ provider: 'anthropic', kind: 'api', label: 'API', config: {} });
  // What the brief should name: a proposal waiting and a pipeline in flight.
  repos.proposals.create({
    taskKind: 'github.merge',
    integration: 'github',
    title: 'Merge acme/web#7',
    action: {},
    previewMd: '',
    sourceKind: 'pr',
    sourceId: 'acme/web#7',
    agentId: null,
    actor: 'user',
    expiresAt: Date.now() + 86_400_000,
  });
  repos.pipelineRuns.create({ pipeline: repos.pipelines.list()[0]!, prId: 'acme/web#9', status: 'waiting_approval' });
  repos.audit.record({ actor: 'user', taskKind: 'github.push', integration: 'github', action: {}, proposalId: null, result: 'ok', detail: 'pushed' });
  seedBrainAgents(repos);
  return { db, repos, backend, runner, notes };
}

describe('morning brief and end-of-day report', () => {
  it('are built-in agents on weekday crons, enabled by default (disabled in test builds when asked)', () => {
    const { repos } = setup();
    expect(repos.agents.bySeedKey(MORNING_BRIEF_SEED)).toMatchObject({
      name: 'Morning brief',
      enabled: true,
      action: 'brief',
      trigger: { kind: 'cron', expr: '30 8 * * 1-5' },
    });
    expect(repos.agents.bySeedKey(EOD_REPORT_SEED)).toMatchObject({
      name: 'End-of-day report',
      enabled: true,
      action: 'eod',
      trigger: { kind: 'cron', expr: '30 17 * * 1-5' },
    });
    const r2 = testDb().repos;
    seedBrainAgents(r2, { briefsEnabled: false });
    expect(r2.agents.bySeedKey(MORNING_BRIEF_SEED)!.enabled).toBe(false);
  });

  it('the morning brief names open proposals and a pipeline in flight, as a dated note and one Inbox item', async () => {
    const { db, repos, backend, runner, notes } = setup();
    const agent = repos.agents.bySeedKey(MORNING_BRIEF_SEED)!;
    const run = await runner.run(agent.id, { kind: 'cron', at: Date.now() })!.done;
    expect(run).toMatchObject({ status: 'done', needsAttention: false, summary: expect.stringMatching(/^Morning brief \d{4}-\d{2}-\d{2} written$/) });
    const prompt = backend.prompts[0]!;
    expect(prompt).toContain('- Merge acme/web#7 (github.merge, mine');
    expect(prompt).toContain('- acme/web#9: waiting_approval');
    expect(prompt).toContain('- Login flake keeps coming back');
    expect(prompt).not.toContain('## What Brian did today');
    const [note] = repos.brainNotes.listByKind('note');
    expect(note!.title).toMatch(/^Morning brief \d{4}-\d{2}-\d{2}$/);
    expect(note!.body).toContain('Merge acme/web#7');
    expect(note!.body).toContain('acme/web#9: waiting_approval');
    expect(notes).toEqual([
      expect.objectContaining({ sourceKind: 'brain_brief', title: note!.title, target: { view: 'note', id: note!.id }, tier: 'attention' }),
    ]);
    expect((db.prepare("SELECT COUNT(*) AS n FROM app_events WHERE kind = 'brief_generated'").get() as { n: number }).n).toBe(1);
    // Its own archived conversation, not the agent's running one.
    const conv = repos.conversations.get(run.conversationId!)!;
    expect(conv).toMatchObject({ archived: true, title: note!.title });
  });

  it('the end-of-day report adds what Brian did today', async () => {
    const { repos, backend, runner } = setup();
    const agent = repos.agents.bySeedKey(EOD_REPORT_SEED)!;
    const run = await runner.run(agent.id, { kind: 'manual' })!.done;
    expect(run.status).toBe('done');
    expect(backend.prompts[0]).toContain('## What Brian did today');
    expect(backend.prompts[0]).toMatch(/- \d\d:\d\d github\.push: ok \(pushed\)/);
    expect(repos.brainNotes.listByKind('note')[0]!.title).toMatch(/^End-of-day report /);
  });
});
