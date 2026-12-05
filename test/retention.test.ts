import { describe, expect, it } from 'vitest';
import { ipcConfirmations } from '../src/main/ipc/policy';
import { Retention } from '../src/main/retention/retention';
import { testDb } from './helpers/db';

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 1);
const OLD = NOW - 400 * DAY;
const RECENT = NOW - 10 * DAY;

function setup() {
  const t = testDb();
  const { db, repos } = t;
  let n = 0;
  const id = () => `row-${++n}`;
  const count = (table: string) => (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
  const event = (kind: string, at: number) => db.prepare("INSERT INTO app_events (id, kind, meta_json, created_at) VALUES (?, ?, '{}', ?)").run(id(), kind, at);
  const usage = (at: number) =>
    void repos.usage.insert({
      messageId: null,
      accountId: null,
      modelId: 'm',
      input: 1,
      output: 1,
      cacheRead: 0,
      cacheWrite: 0,
      costUsd: 0.01,
      costSource: 'computed',
      createdAt: at,
    });
  const agent = repos.agents.create({
    name: 'Digest',
    trigger: { kind: 'manual' },
    enabled: true,
    prompt: 'Check my PRs.',
    personaId: null,
    providerId: 'anthropic',
    accountId: null,
    modelId: 'claude-haiku-4-5',
    tools: [],
    skills: [],
    trusted: false,
    action: 'turn',
  });
  const agentRun = (status: string, at: number, over: { needsAttention?: boolean; seen?: boolean } = {}) => {
    const runId = id();
    db.prepare(
      `INSERT INTO agent_runs (id, agent_id, trigger_json, status, needs_attention, started_at, finished_at, seen_at) VALUES (?, ?, '{"kind":"manual"}', ?, ?, ?, ?, ?)`,
    ).run(runId, agent.id, status, over.needsAttention ? 1 : 0, at, status === 'running' ? null : at + 1000, over.seen ? at + 2000 : null);
    return runId;
  };
  const pipelineRun = (status: string, at: number) => {
    const runId = id();
    db.prepare(`INSERT INTO pipeline_runs (id, pipeline_json, pr_id, status, started_at, finished_at) VALUES (?, '{}', 'acme/web#1', ?, ?, ?)`).run(
      runId,
      status,
      at,
      ['done', 'failed', 'stopped'].includes(status) ? at + 1000 : null,
    );
    db.prepare(`INSERT INTO pipeline_stage_runs (id, run_id, stage_index, stage_kind, status, started_at) VALUES (?, ?, 0, 'review', 'done', ?)`).run(
      id(),
      runId,
      at,
    );
    return runId;
  };
  const has = (table: string, rowId: string) => !!db.prepare(`SELECT 1 FROM ${table} WHERE id = ?`).get(rowId);
  return { ...t, retention: new Retention(repos), count, event, usage, agentRun, pipelineRun, has };
}

describe('history retention', () => {
  it('deletes events, usage and finished runs older than a year, and nothing newer', () => {
    const s = setup();
    s.event('chat_turn', OLD);
    s.event('chat_turn', RECENT);
    s.usage(OLD);
    s.usage(RECENT);
    const oldRun = s.agentRun('done', OLD, { seen: true });
    const newRun = s.agentRun('done', RECENT, { seen: true });
    const oldPipeline = s.pipelineRun('done', OLD);
    const newPipeline = s.pipelineRun('failed', RECENT);

    expect(s.retention.run(NOW)).toEqual({ events: 1, usage: 1, agentRuns: 1, pipelineRuns: 1 });
    expect([s.count('app_events'), s.count('usage_events')]).toEqual([1, 1]);
    expect([s.has('agent_runs', oldRun), s.has('agent_runs', newRun)]).toEqual([false, true]);
    expect([s.has('pipeline_runs', oldPipeline), s.has('pipeline_runs', newPipeline)]).toEqual([false, true]);
    // A deleted pipeline run takes its stage runs with it.
    expect(s.count('pipeline_stage_runs')).toBe(1);
    expect(s.retention.info()).toEqual({ days: 365, lastRunAt: NOW, lastDeleted: 4 });
    // A second pass finds nothing.
    expect(s.retention.run(NOW)).toEqual({ events: 0, usage: 0, agentRuns: 0, pipelineRuns: 0 });
  });

  it('keeps a run that is still going or that the Inbox still lists, however old', () => {
    const s = setup();
    const kept = [
      s.agentRun('running', OLD),
      s.agentRun('error', OLD),
      s.agentRun('done', OLD, { needsAttention: true }),
      s.pipelineRun('paused', OLD),
      s.pipelineRun('waiting_approval', OLD),
    ];
    const gone = [s.agentRun('error', OLD, { seen: true }), s.agentRun('done', OLD, { needsAttention: true, seen: true }), s.agentRun('done', OLD)];
    s.retention.run(NOW);
    expect(kept.map((id) => s.has('agent_runs', id) || s.has('pipeline_runs', id))).toEqual([true, true, true, true, true]);
    expect(gone.map((id) => s.has('agent_runs', id))).toEqual([false, false, false]);
  });

  it('keeps the onboarding events, which setup metrics read for good', () => {
    const s = setup();
    s.event('onboarding_step', OLD);
    s.event('onboarding_finished', OLD);
    s.event('chat_turn', OLD);
    expect(s.retention.run(NOW)?.events).toBe(1);
    expect(s.count('app_events')).toBe(2);
  });

  it('deletes nothing when history is kept forever', () => {
    const s = setup();
    s.event('chat_turn', OLD);
    s.usage(OLD);
    s.repos.settings.set('history_days', '0');
    expect(s.retention.run(NOW)).toBeNull();
    expect([s.count('app_events'), s.count('usage_events')]).toEqual([1, 1]);
  });

  it('cleans up at once when the period is changed', () => {
    const s = setup();
    s.event('chat_turn', NOW - 120 * DAY);
    s.event('chat_turn', NOW - 60 * DAY);
    expect(s.retention.run(NOW)?.events).toBe(0);
    expect(s.retention.setDays(90, NOW)).toEqual({ days: 90, lastRunAt: NOW, lastDeleted: 1 });
    expect(s.count('app_events')).toBe(1);
  });

  it('keeps the current month whatever the period: a monthly budget still adds it up', () => {
    const s = setup();
    s.repos.settings.set('history_days', '30');
    // Late on the 31st, local time: the 1st is more than 30 days back.
    const now = new Date(2026, 11, 31, 23, 0).getTime();
    const first = new Date(2026, 11, 1, 9, 0).getTime();
    s.usage(first);
    s.usage(first - DAY);
    expect(s.retention.run(now)?.usage).toBe(1);
    expect(s.count('usage_events')).toBe(1);
  });

  it('a scheduled clean-up waits a day when the clock is far past the last one', () => {
    const s = setup();
    s.event('chat_turn', RECENT);
    expect(s.retention.tick(NOW)).toEqual({ events: 0, usage: 0, agentRuns: 0, pipelineRuns: 0 });
    // The clock says it is two years later: by it, everything has aged out.
    const later = NOW + 730 * DAY;
    expect(s.retention.tick(later)).toBeNull();
    expect(s.count('app_events')).toBe(1);
    expect(s.retention.info().lastRunAt).toBe(NOW);
    // Set right again, the next one runs as usual and deletes nothing that is recent.
    expect(s.retention.tick(NOW + DAY)?.events).toBe(0);
    expect(s.count('app_events')).toBe(1);
    // A clock that still says so a day later is believed.
    s.retention.tick(later);
    expect(s.retention.tick(later + DAY)?.events).toBe(1);
  });

  it('falls back to a year when the stored period makes no sense', () => {
    const s = setup();
    for (const bad of ['', 'soon', '-5', '3', '1.5']) {
      s.repos.settings.set('history_days', bad);
      expect(s.retention.days(), bad).toBe(365);
    }
  });

  it('asks before a shorter period deletes data, and not before a longer one', () => {
    const { repos } = setup();
    const ask = (days: number) => ipcConfirmations(repos)['retention:set']!({ days });
    // A year is the default.
    expect(ask(90)).toMatchObject({ message: 'Delete history older than 90 days?', action: 'Delete older history' });
    expect(ask(365)).toBeNull();
    expect(ask(730)).toBeNull();
    expect(ask(0)).toBeNull();
    repos.settings.set('history_days', '0');
    expect(ask(730)?.message).toBe('Delete history older than 2 years?');
    expect(ask(730)?.detail).toContain('It is Forever now.');
    // A stored value the clean-up reads as a year is a year here too: 90 days is shorter, though more than 3.
    repos.settings.set('history_days', '3');
    expect(ask(90)?.detail).toContain('It is 1 year now.');
    expect(ask(365)).toBeNull();
  });
});
