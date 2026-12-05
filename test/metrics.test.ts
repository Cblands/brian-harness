import { describe, expect, it } from 'vitest';
import { ALL_APP_EVENT_KINDS } from '@shared/types';
import { metricsSummary } from '../src/main/metrics/metrics';
import { FakeBackend } from './helpers/backends';
import { testDb } from './helpers/db';
import { testOrchestrator } from './helpers/orchestrator';

const DAY = 86_400_000;
const labels = { account: (id: string) => id, provider: (id: string) => id };

function setup() {
  const { db, repos, tracker } = testDb();
  const echo = new FakeBackend('openai-api', async function* (req) {
    yield { type: 'text_delta', text: `ok from ${req.account.label}` };
    yield { type: 'usage', usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0 } };
    yield { type: 'done' };
  });
  const orch = testOrchestrator({ repos, backends: [echo], tracker });
  return { db, repos, tracker, orch };
}

describe('metrics', () => {
  it('renders a complete zero state', () => {
    const { db } = setup();
    const m = metricsSummary(db, { from: null, to: Date.now() }, labels);
    expect(m.tiles.map((t) => t.value)).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0]);
    expect(m.tiles.find((t) => t.key === 'review_precision')!.display).toBe('—');
    expect(m.derived.reviewPrecision).toBeNull();
    expect(m.kinds).toHaveLength(ALL_APP_EVENT_KINDS.length);
    expect(m.kinds.every((k) => k.count === 0 && k.buckets.length === 12)).toBe(true);
    expect(m.derived).toEqual({
      daysActivePerWeek: null,
      draftAcceptanceRate: null,
      medianTimeToFirstFindingMs: null,
      proposals: null,
      reviewPrecision: null,
      pipelines: null,
      verdicts: null,
    });
  });

  it('derives review precision and pipeline outcomes from pipeline events', () => {
    const { db, tracker } = setup();
    for (let i = 0; i < 2; i++) tracker.track('finding_confirmed');
    tracker.track('finding_dismissed');
    tracker.track('pipeline_converged');
    tracker.track('fix_cycle');
    const m = metricsSummary(db, { from: null, to: Date.now() + 1 }, labels);
    const tile = m.tiles.find((t) => t.key === 'review_precision')!;
    expect(tile).toMatchObject({ value: 67, display: '67%', label: 'Review precision' });
    expect(m.derived.reviewPrecision).toBeCloseTo(2 / 3);
    expect(m.derived.pipelines).toEqual({ converged: 1, gaveUp: 0, fixCycles: 1 });
  });

  it('on-call tiles: alerts investigated, median time to finding, verdict mix', () => {
    const { db, tracker } = setup();
    for (const [verdict, ms] of [
      ['known', 120_000],
      ['noise', 240_000],
      ['known', 600_000],
    ] as const) {
      tracker.track('alert_investigated', { meta: { verdict } });
      tracker.track('investigation_time_to_finding_ms', { meta: { durationMs: ms } });
    }
    const m = metricsSummary(db, { from: null, to: Date.now() + 1 }, labels);
    const tile = (k: string) => m.tiles.find((t) => t.key === k)!;
    expect(tile('alerts_investigated').value).toBe(3);
    expect(tile('time_to_finding')).toMatchObject({ value: 4, display: '4.0 min' });
    expect(tile('verdict_mix')).toMatchObject({ value: 3, display: '2 known · 1 noise' });
    expect(m.derived.verdicts).toEqual({ known: 2, noise: 1 });
    expect(m.derived.medianTimeToFirstFindingMs).toBe(240_000);
  });

  it('three turns with one model switch and one failover', async () => {
    const { db, repos, orch } = setup();
    repos.providers.create({ id: 'mock', label: 'Mock', family: 'openai', baseUrl: 'http://127.0.0.1:1/v1' });
    for (const id of ['m-large', 'm-small']) {
      repos.models.create({ provider: 'mock', id, displayName: id, inPrice: 1, outPrice: 1, cacheReadPrice: null, cacheWritePrice: null, contextWindow: null });
    }
    const a = repos.accounts.create({ provider: 'mock', kind: 'api', label: 'A', config: {} });
    const b = repos.accounts.create({ provider: 'mock', kind: 'api', label: 'B', config: {} });
    const conv = repos.conversations.create({});
    const send = (modelId: string) => orch.send({ conversationId: conv.id, text: 'hi', accountId: a.id, providerId: 'mock', modelId }).done;

    await send('m-large');
    await send('m-small'); // model switch
    repos.accounts.setCooldown(a.id, Date.now() + 60_000, 'manual');
    const t3 = await send('m-small'); // served by B: failover, no switch
    expect(t3.accountId).toBe(b.id);

    const m = metricsSummary(db, { from: Date.now() - 7 * DAY, to: Date.now() + 1 }, labels);
    const count = (k: string) => m.kinds.find((x) => x.kind === k)!.count;
    expect(count('chat_turn')).toBe(3);
    expect(count('model_switch')).toBe(1);
    expect(count('account_failover')).toBe(1);
    expect(m.tiles.find((t) => t.key === 'days_active')!.value).toBe(1);
    expect(m.breakdowns.provider).toEqual([{ key: 'mock', label: 'mock', chatTurns: 3, agentRuns: 0 }]);
    expect(Object.fromEntries(m.breakdowns.account.map((r) => [r.key, r.chatTurns]))).toEqual({ [a.id]: 2, [b.id]: 1 });
  });

  it('range filters: a backdated event counts in "all" but not in 7d', () => {
    const { db, tracker } = setup();
    const now = Date.now();
    tracker.track('chat_turn', { at: now });
    tracker.track('chat_turn', { at: now - 40 * DAY });
    const week = metricsSummary(db, { from: now - 7 * DAY, to: now + 1 }, labels);
    const all = metricsSummary(db, { from: null, to: now + 1 }, labels);
    const turns = (m: typeof week) => m.tiles.find((t) => t.key === 'chat_turns')!.value;
    expect([turns(week), turns(all)]).toEqual([1, 2]);
    expect(all.tiles.find((t) => t.key === 'days_active')!.value).toBe(2);
    const strip = all.kinds.find((k) => k.kind === 'chat_turn')!.buckets;
    expect(strip[0]).toBe(1);
    expect(strip[11]).toBe(1);
  });

  it('collapses as-you-type search refinements into one search_run', () => {
    const { db, tracker } = setup();
    const t = Date.now();
    tracker.trackSearch('bis', t);
    tracker.trackSearch('bisc', t + 200);
    tracker.trackSearch('biscuit', t + 400);
    tracker.trackSearch('teal', t + 600);
    tracker.trackSearch('biscuit', t + 10_000);
    const rows = db.prepare("SELECT meta_json FROM app_events WHERE kind = 'search_run' ORDER BY created_at").all() as { meta_json: string }[];
    // The length of each settled query is kept; what was searched for is not.
    expect(rows.map((r) => JSON.parse(r.meta_json) as unknown)).toEqual([{ chars: 7 }, { chars: 4 }, { chars: 7 }]);
    expect(JSON.stringify(db.prepare('SELECT * FROM app_events').all())).not.toMatch(/bis|teal/);
  });

  it('derives rates only when their inputs exist', () => {
    const { db, tracker } = setup();
    const now = Date.now();
    tracker.track('slack_draft_sent_unedited', { at: now });
    tracker.track('slack_draft_sent_unedited', { at: now });
    tracker.track('slack_draft_sent_edited', { at: now });
    for (const ms of [60_000, 180_000, 120_000]) tracker.track('investigation_time_to_finding_ms', { at: now, meta: { durationMs: ms } });
    tracker.track('proposal_approved', { at: now });
    const m = metricsSummary(db, { from: now - DAY, to: now + 1 }, labels);
    expect(m.derived.draftAcceptanceRate).toBeCloseTo(2 / 3);
    expect(m.derived.medianTimeToFirstFindingMs).toBe(120_000);
    expect(m.derived.proposals).toEqual({ approved: 1, rejected: 0 });
  });
});
