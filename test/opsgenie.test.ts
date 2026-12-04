import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { BrianEvent } from '@shared/agents';
import type { Repos } from '../src/main/db/repos/index';
import { OpsGenieClient } from '../src/main/oncall/providers/opsgenie';
import { OPSGENIE_READ_KEY, OPSGENIE_WRITE_KEY, OnCallMonitor, alertTier, resolveQuery } from '../src/main/oncall/monitor';
import { OnCallError } from '../src/main/oncall/providers/types';
import { Proposals } from '../src/main/autonomy/proposals';
import { OnCallWrites, registerOnCallExecutors } from '../src/main/oncall/actions';
import { Jobs } from '../src/main/jobs/jobs';
import { eventCount, testDb } from './helpers/db';
// @ts-expect-error plain .mjs test fixture
import { matches, startFakeOpsGenie } from '../e2e/fakes/fake-opsgenie.mjs';

type Fake = Awaited<ReturnType<typeof startFakeOpsGenie>>;
const ME = 'me@example.com';

let fake: Fake;
beforeEach(async () => {
  fake = await startFakeOpsGenie();
});
afterEach(() => fake.close());

function client(key = 'og-read') {
  return new OpsGenieClient({ apiKey: key, region: 'us', baseUrl: fake.base, writeWaitMs: 3000 });
}

function setup() {
  const { db, repos, tracker } = testDb();
  const store = new Map<string, string>([
    [OPSGENIE_READ_KEY, 'og-read'],
    [OPSGENIE_WRITE_KEY, 'og-write'],
  ]);
  const secrets = {
    get: (k: string) => store.get(k) ?? null,
    set: (k: string, v: string) => void store.set(k, v),
    delete: (k: string) => void store.delete(k),
  };
  repos.settings.set('opsgenie_username', ME);
  // On call through the switch unless a test says otherwise (off call, nothing acts on alerts).
  repos.settings.set('oncall_mode', 'manual');
  repos.settings.set('oncall_manual', '1');
  const events: BrianEvent[] = [];
  const banners: { title: string; bypassQuiet: boolean }[] = [];
  const clients = new Map<string, OpsGenieClient>();
  const monitor = new OnCallMonitor({
    repos,
    secrets,
    // Like the app: one client per key (it remembers the account name for links).
    provider: (_s, purpose) => {
      const key = (purpose === 'write' ? store.get(OPSGENIE_WRITE_KEY) : null) ?? store.get(OPSGENIE_READ_KEY)!;
      return clients.get(key) ?? clients.set(key, new OpsGenieClient({ apiKey: key, region: 'us', baseUrl: fake.base })).get(key)!;
    },
    tracker,
    banner: (n) => banners.push({ title: n.title, bypassQuiet: n.bypassQuiet }),
    onEvent: (e) => events.push(e),
    onChanged: () => {},
  });
  const count = (k: string) => eventCount(db, k);
  return { db, repos, monitor, events, banners, secrets, tracker, count };
}

/** My open alerts as the On-call view lists them (alerts are not Inbox rows). */
const mineOpen = (repos: Repos) => repos.alerts.listOpen().filter((a) => a.scope === 'mine');

describe('fake OpsGenie query language', () => {
  it('evaluates field:value, AND, OR, NOT and parentheses', () => {
    const a = { status: 'open', owner: ME, recipients: ['x@example.com'], teams: ['Platform'], tags: ['db'], priority: 'P2' };
    expect(matches(resolveQuery('status:open AND (owner:<me> OR recipients:<me>)', ME), a)).toBe(true);
    expect(matches('status:closed', a)).toBe(false);
    expect(matches('teams:"Platform" AND NOT tag:web', a)).toBe(true);
    expect(matches('recipients: x@example.com', a)).toBe(true);
  });
});

describe('OpsGenie client', () => {
  it('lists open alerts matching a query, newest first, with OpsGenie fields', async () => {
    fake.addAlert({ message: 'old', owner: ME, priority: 'P3', createdAt: Date.now() - 60_000 });
    fake.addAlert({ message: 'new', recipients: [ME], priority: 'P1', tags: ['db'], alias: 'db-cpu' });
    fake.addAlert({ message: 'not mine', owner: 'other@example.com' });
    const list = await client().listOpenAlerts(resolveQuery('status:open AND (owner:<me> OR recipients:<me>)', ME));
    expect(list.map((a) => a.message)).toEqual(['new', 'old']);
    expect(list[0]).toMatchObject({ priority: 'P1', tags: ['db'], alias: 'db-cpu', status: 'open', acknowledged: false });
    expect(fake.state.calls[0].path).toBe('/v2/alerts');
  });

  it('reads detail, notes and logs', async () => {
    const a = fake.addAlert({ message: 'm', owner: ME, description: 'CPU high', details: { region: 'us-east-1' } });
    a.notes.push({ note: 'looking', owner: 'x', createdAt: Date.now() });
    const c = client();
    const d = await c.getAlert(a.id);
    expect(d).toMatchObject({ description: 'CPU high', details: { region: 'us-east-1' } });
    expect((await c.getNotes(a.id)).map((n) => n.note)).toEqual(['looking']);
    expect((await c.getLogs(a.id)).map((l) => l.log)).toEqual(['Alert created']);
    expect(await c.getAlert('missing')).toBeNull();
  });

  it('acknowledges through an asynchronous request and follows it', async () => {
    const a = fake.addAlert({ message: 'm', owner: ME });
    const r = await client('og-write').ack(a.id, { user: ME, note: 'on it' });
    expect(r.done).toBe(true);
    expect(fake.get(a.id).acknowledged).toBe(true);
    expect(fake.get(a.id).notes.map((n: { note: string }) => n.note)).toEqual(['on it']);
  });

  it('classifies auth failures, missing write rights and throttling', async () => {
    await expect(new OpsGenieClient({ apiKey: 'nope', region: 'us', baseUrl: fake.base }).listOpenAlerts('status:open')).rejects.toMatchObject({
      kind: 'auth',
    });
    const a = fake.addAlert({ message: 'm', owner: ME });
    await expect(client('og-read').ack(a.id, { user: ME })).rejects.toMatchObject({ kind: 'auth' });
    fake.state.throttleNext = 1;
    const err = await client()
      .listOpenAlerts('status:open')
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(OnCallError);
    expect(err).toMatchObject({ kind: 'throttled', retryAfterMs: 1000 });
  });
});

describe('OpsGenie monitor', () => {
  it('records a baseline first, then raises events, rows and banners for my alerts', async () => {
    const { repos, monitor, events, banners, count } = setup();
    fake.addAlert({ message: 'already open', owner: ME, priority: 'P2' });
    await monitor.poll();
    expect(events).toEqual([]);
    expect(banners).toEqual([]);
    expect(mineOpen(repos)).toHaveLength(1);

    const a = fake.addAlert({ message: 'DB CPU high', owner: ME, priority: 'P2', description: 'cpu > 90%' });
    fake.addAlert({ message: 'someone else', owner: 'other@example.com', priority: 'P1' });
    await monitor.poll();
    expect(events.map((e) => e.name)).toEqual(['alert.opened']);
    expect(events[0]!.payload).toMatchObject({ alertId: a.id, priority: 'P2' });
    expect(banners).toEqual([{ title: `P2 alert #${a.tinyId}`, bypassQuiet: true }]);
    expect(count('alert_flagged')).toBe(1);
    expect(alertTier(mineOpen(repos).find((x) => x.id === a.id)!)).toBe('attention');
    expect(repos.alerts.get(a.id)!.description).toBe('cpu > 90%');
    expect(repos.alertLogs.list(a.id)).toHaveLength(1);

    // Escalation, then someone else acknowledges, then it closes.
    fake.touch(a.id, { priority: 'P1' });
    await monitor.poll();
    expect(events.at(-1)).toMatchObject({ name: 'alert.escalated', payload: { priority: 'P1', previousPriority: 'P2' } });
    fake.ack(a.id, 'other@example.com');
    await monitor.poll();
    expect(events.at(-1)!.name).toBe('alert.acked');
    expect(repos.alerts.get(a.id)!.acknowledgedBy).toBe('other@example.com');
    expect(alertTier(repos.alerts.get(a.id)!)).toBe('activity');
    fake.closeAlert(a.id);
    await monitor.poll();
    expect(monitor.state.lastPollError).toBeNull();
    expect(events.at(-1)!.name).toBe('alert.closed');
    expect(mineOpen(repos).some((x) => x.id === a.id)).toBe(false);
    expect(repos.alerts.get(a.id)!.status).toBe('closed');
  });

  it('drops a reassigned alert from the Inbox without calling it closed', async () => {
    const { repos, monitor, events } = setup();
    await monitor.poll();
    const a = fake.addAlert({ message: 'm', owner: ME, priority: 'P3' });
    await monitor.poll();
    fake.touch(a.id, { owner: 'other@example.com' });
    await monitor.poll();
    expect(events.map((e) => e.name)).toEqual(['alert.opened']);
    expect(repos.alerts.get(a.id)!.scope).toBeNull();
    expect(mineOpen(repos)).toHaveLength(0);
  });

  it('backs off when throttled and keeps the last good state', async () => {
    const { monitor } = setup();
    await monitor.poll();
    fake.state.throttleNext = 1;
    await monitor.poll();
    expect(monitor.state).toMatchObject({ health: 'error', detail: 'Throttled by OpsGenie; backing off' });
    const calls = fake.state.calls.length;
    await monitor.poll();
    expect(fake.state.calls.length).toBe(calls);
  });

  it('team alerts are stored under Team and never reach the Inbox', async () => {
    const { repos, monitor } = setup();
    repos.settings.set('opsgenie_team_query', 'status:open AND teams:"Platform"');
    fake.addAlert({ message: 'team thing', owner: 'other@example.com', teams: ['Platform'], priority: 'P1' });
    await monitor.poll();
    expect(repos.alerts.listOpen().map((a) => a.scope)).toEqual(['team']);
    expect(mineOpen(repos)).toHaveLength(0);
  });

  it('tiers: unacknowledged P1–P3 need me, P4–P5 and acknowledged are activity', () => {
    expect(alertTier({ priority: 'P3', acknowledged: false })).toBe('attention');
    expect(alertTier({ priority: 'P4', acknowledged: false })).toBe('activity');
    expect(alertTier({ priority: 'P1', acknowledged: true })).toBe('activity');
  });
});

describe('on call or not', () => {
  it('reads it from my OpsGenie schedules, with the shift end from the timeline', async () => {
    const { repos, monitor } = setup();
    repos.settings.set('oncall_mode', 'schedule');
    fake.setOnCall(ME, true, { schedule: 'Platform Primary', hours: 8 });
    fake.setOnCall('other@example.com', true, { schedule: 'Data Primary' });
    await monitor.poll();
    expect(monitor.onCall).toMatchObject({ onCall: true, source: 'schedule', schedules: [{ name: 'Platform Primary', onCall: true }] });
    expect(Math.abs(monitor.onCall.until! - (Date.now() + 8 * 3_600_000))).toBeLessThan(60_000);
    fake.setOnCall(ME, false, { schedule: 'Platform Primary' });
    await monitor.poll();
    expect(monitor.onCall).toMatchObject({ onCall: false, source: 'schedule', until: null });
  });

  it('falls back to the switch when the key cannot read schedules', async () => {
    const { repos, monitor } = setup();
    repos.settings.set('oncall_mode', 'schedule');
    fake.state.configAccess = false;
    await monitor.poll();
    expect(monitor.onCall).toMatchObject({ onCall: true, source: 'fallback' });
    expect(monitor.onCall.detail).toMatch(/can't read schedules .*configuration access.*manual switch/);
  });

  it('off call: alerts are fetched rarely (Poll now always fetches); flips are reported', async () => {
    const { repos } = setup();
    const flips: boolean[] = [];
    const m2 = new OnCallMonitor({
      repos,
      secrets: { get: (k: string) => (k === OPSGENIE_READ_KEY ? 'og-read' : null) },
      provider: () => new OpsGenieClient({ apiKey: 'og-read', region: 'us', baseUrl: fake.base }),
      banner: () => {},
      onEvent: () => {},
      onOnCallChanged: (on) => flips.push(on),
      onChanged: () => {},
    });
    repos.settings.set('oncall_manual', '0');
    const lists = () => fake.state.calls.filter((c: { path: string }) => c.path === '/v2/alerts').length;
    await m2.poll();
    expect(lists()).toBe(1);
    await m2.poll();
    await m2.poll();
    expect(lists()).toBe(1);
    expect(m2.state.detail).toBe('Off call: alerts are checked every day');
    await m2.poll(true);
    expect(lists()).toBe(2);
    repos.settings.set('oncall_manual', '1');
    await m2.poll();
    expect(lists()).toBe(3);
    expect(flips).toEqual([true]);
    await m2.poll();
    expect(lists()).toBe(4);
  });

  it('off call: alerts are kept up to date but raise no events or banners; coming on call they do', async () => {
    const { repos, monitor, events, banners } = setup();
    repos.settings.set('oncall_manual', '0');
    repos.settings.set('opsgenie_offcall_poll_minutes', '0');
    await monitor.poll();
    const a = fake.addAlert({ message: 'm', owner: ME, priority: 'P1' });
    const acked = fake.addAlert({ message: 'acked', owner: ME, priority: 'P2' });
    fake.ack(acked.id, 'someone@example.com');
    await monitor.poll();
    expect(repos.alerts.get(a.id)).toBeTruthy();
    expect(events).toEqual([]);
    expect(banners).toEqual([]);
    repos.settings.set('oncall_manual', '1');
    await monitor.poll();
    expect(events.map((e) => [e.name, e.payload.alertId])).toEqual([['alert.opened', a.id]]);
    expect(banners).toHaveLength(1);
  });
});

describe('OpsGenie writes', () => {
  it('follow the autonomy dial; an approved ack runs, is audited with the proposal id and refreshes the alert', async () => {
    const { db, repos, monitor, events, tracker, count } = setup();
    const proposals = new Proposals({ repos, jobs: new Jobs(repos, () => {}), tracker, onChanged: () => {} });
    registerOnCallExecutors(proposals, {
      repos,
      tracker,
      writer: () => ({ provider: new OpsGenieClient({ apiKey: 'og-write', region: 'us', baseUrl: fake.base, writeWaitMs: 3000 }), user: ME }),
      refresh: (id) => monitor.refresh(id),
    });
    const writes = new OnCallWrites(proposals, repos);
    await monitor.poll();
    const a = fake.addAlert({ message: 'm', owner: ME, priority: 'P2' });
    await monitor.poll();

    await expect(writes.propose('opsgenie.ack', a.id)).rejects.toThrow(/Observe/);
    repos.autonomy.set('opsgenie.ack', 'act_with_approval');
    const r = await writes.propose('opsgenie.ack', a.id);
    expect(r.executed).toBe(false);
    expect(fake.get(a.id).acknowledged).toBe(false);
    await proposals.approve(r.proposal.id);
    expect(fake.get(a.id).acknowledged).toBe(true);
    expect(fake.get(a.id).report.acknowledgedBy).toBe(ME);
    const audit = db.prepare("SELECT * FROM audit_log WHERE task_kind = 'opsgenie.ack'").get() as { proposal_id: string; result: string };
    expect(audit).toMatchObject({ proposal_id: r.proposal.id, result: 'ok' });
    expect(repos.alerts.get(a.id)!.acknowledged).toBe(true);
    expect(events.at(-1)!.name).toBe('alert.acked');
    expect(count('alert_acked')).toBe(1);
  });
});
