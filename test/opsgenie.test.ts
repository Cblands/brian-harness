import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { BrianEvent } from '@shared/agents';
import type { Repos } from '../src/main/db/repos/index';
import { OpsGenieClient } from '../src/main/oncall/providers/opsgenie';
import { OPSGENIE_READ_KEY, OnCallMonitor, alertTier, resolveQuery } from '../src/main/oncall/monitor';
import { OnCallError } from '../src/main/oncall/providers/types';
import { Proposals } from '../src/main/autonomy/proposals';
import { OnCallWrites, registerOnCallExecutors } from '../src/main/oncall/actions';
import { Jobs } from '../src/main/jobs/jobs';
import { AutoAcker } from '../src/main/oncall/autoAck';
import { alertFingerprint } from '../src/shared/oncall';
import { eventCount, testDb } from './helpers/db';
// @ts-expect-error plain .mjs test fixture
import { matches, startFakeOpsGenie } from '../e2e/fakes/fake-opsgenie.mjs';
import { yes } from './helpers/confirm';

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
  repos.settings.set('opsgenie_username', ME);
  // On call through the switch unless a test says otherwise (off call, nothing acts on alerts).
  repos.settings.set('oncall_mode', 'manual');
  repos.settings.set('oncall_manual', '1');
  const events: BrianEvent[] = [];
  const banners: { title: string; bypassQuiet: boolean }[] = [];
  const reader = new OpsGenieClient({ apiKey: 'og-read', region: 'us', baseUrl: fake.base });
  /** What the monitor told the windows: that alerts changed, or only that a poll ended. */
  const told = { changed: 0, polled: 0 };
  const monitor = new OnCallMonitor({
    repos,
    secrets: { get: (k: string) => (k === OPSGENIE_READ_KEY ? 'og-read' : null) },
    // Like the app: one client for the key (it remembers the account name for links). The monitor only reads.
    provider: () => reader,
    tracker,
    banner: (n) => banners.push({ title: n.title, bypassQuiet: n.bypassQuiet }),
    onEvent: (e) => events.push(e),
    onChanged: () => told.changed++,
    onPolled: () => told.polled++,
  });
  const count = (k: string) => eventCount(db, k);
  return { db, repos, monitor, events, banners, tracker, count, told };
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

  // The windows answer "changed" by loading the alerts, the Inbox and the metrics again, and a
  // poll runs every few seconds on call: a poll that found nothing new must not send it.
  it('tells the windows that alerts changed only when a poll changed one', async () => {
    const { monitor, told } = setup();
    const a = fake.addAlert({ message: 'DB CPU high', owner: ME, priority: 'P2' });
    await monitor.poll();
    expect(told).toEqual({ changed: 1, polled: 0 });

    await monitor.poll();
    await monitor.poll();
    expect(told).toEqual({ changed: 1, polled: 2 }); // the same alert, as it was

    fake.ack(a.id, 'other@example.com');
    await monitor.poll();
    expect(told).toEqual({ changed: 2, polled: 2 });

    fake.touch(a.id); // a new note moves the alert's update time, and its notes are read again
    await monitor.poll();
    expect(told).toEqual({ changed: 3, polled: 2 });

    fake.closeAlert(a.id);
    await monitor.poll();
    expect(told).toEqual({ changed: 4, polled: 2 });

    fake.state.throttleNext = 1; // a failed poll changes the status and no alert
    await monitor.poll();
    expect(monitor.state.health).toBe('error');
    expect(told).toEqual({ changed: 4, polled: 3 });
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

  it('backs off when throttled: the next poll makes no call', async () => {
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

  it('with schedules named in Settings, asks about those and not the ones OpsGenie lists me in', async () => {
    const { repos, monitor } = setup();
    repos.settings.set('oncall_mode', 'schedule');
    fake.setOnCall(ME, true, { schedule: 'Platform Primary' });
    fake.setOnCall('other@example.com', true, { schedule: 'Data Primary' });
    // Named in another case, as someone would type it. I am on call in Platform Primary, which is not asked about.
    repos.settings.set('oncall_schedules', JSON.stringify(['DATA primary ']));
    await monitor.poll();
    expect(monitor.onCall).toMatchObject({ onCall: false, source: 'schedule', schedules: [{ name: 'Data Primary', onCall: false }] });
    const paths = fake.state.calls.map((c: { path: string }) => c.path);
    expect(paths).toContain('/v2/schedules');
    expect(paths.some((p: string) => p.startsWith('/v2/users/'))).toBe(false);
    // The person named there goes off call and I come on: the same named schedule now says so.
    fake.setOnCall('other@example.com', false, { schedule: 'Data Primary' });
    fake.setOnCall(ME, true, { schedule: 'Data Primary', hours: 4 });
    await monitor.poll();
    expect(monitor.onCall).toMatchObject({ onCall: true, source: 'schedule', schedules: [{ name: 'Data Primary', onCall: true }] });
    expect(Math.abs(monitor.onCall.until! - (Date.now() + 4 * 3_600_000))).toBeLessThan(60_000);
  });

  it('a named schedule that does not exist is said by name, and the switch is used', async () => {
    const { repos, monitor } = setup();
    repos.settings.set('oncall_mode', 'schedule');
    fake.setOnCall(ME, true, { schedule: 'Platform Primary' });
    repos.settings.set('oncall_schedules', JSON.stringify(['Platform Primary', 'Platfrom Secondary']));
    await monitor.poll();
    expect(monitor.onCall).toMatchObject({ onCall: true, source: 'fallback', schedules: [] });
    expect(monitor.onCall.detail).toBe('No OpsGenie schedule named "Platfrom Secondary"; using the manual switch');
  });

  it('falls back to the switch when the key cannot read schedules', async () => {
    const { repos, monitor } = setup();
    repos.settings.set('oncall_mode', 'schedule');
    fake.state.configAccess = false;
    await monitor.poll();
    expect(monitor.onCall).toMatchObject({ onCall: true, source: 'fallback' });
    expect(monitor.onCall.detail).toMatch(/can't read schedules .*configuration access.*manual switch/);
  });

  it('an alert whose notes or activity could not be read is read again on the next poll', async () => {
    const { repos } = setup();
    const told = { changed: 0, polled: 0 };
    const client = new OpsGenieClient({ apiKey: 'og-read', region: 'us', baseUrl: fake.base });
    let failLogs = false;
    const provider = Object.assign(Object.create(client) as OpsGenieClient, {
      getLogs: async (id: string) => {
        if (failLogs) throw new Error('activity is not available');
        return client.getLogs(id);
      },
    });
    const m2 = new OnCallMonitor({
      repos,
      secrets: { get: (k: string) => (k === OPSGENIE_READ_KEY ? 'og-read' : null) },
      provider: () => provider,
      banner: () => {},
      onEvent: () => {},
      onChanged: () => told.changed++,
      onPolled: () => told.polled++,
    });
    const a = fake.addAlert({ message: 'DB CPU high', owner: ME, priority: 'P2' });
    await m2.poll();
    expect(repos.alertNotes.list(a.id)).toEqual([]);

    // A note arrives, and the read of the activity after it fails: nothing of the alert's detail is half-stored.
    fake.get(a.id).notes.push({ note: 'restarting the replica', owner: ME, createdAt: Date.now() });
    fake.touch(a.id);
    failLogs = true;
    await m2.poll();
    expect(m2.state.lastPollError).toMatch(/activity is not available/);
    expect(repos.alertNotes.list(a.id)).toEqual([]);

    // The list says nothing changed since, and the alert is read again all the same. The windows hear of the note.
    failLogs = false;
    const before = told.changed;
    await m2.poll();
    expect(m2.state.lastPollError).toBeNull();
    expect(repos.alertNotes.list(a.id).map((n) => n.note)).toEqual(['restarting the replica']);
    expect(told.changed).toBe(before + 1);
    await m2.poll();
    expect(told.changed).toBe(before + 1);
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
    const proposals = new Proposals({ confirm: yes, repos, jobs: new Jobs(repos, () => {}), tracker, onChanged: () => {} });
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

    await expect(writes.propose('opsgenie.ack', a.id, { agent: { id: 'inv', trusted: false } })).rejects.toThrow(/Observe/);
    repos.autonomy.set('opsgenie.ack', 'act_with_approval');
    const r = await writes.propose('opsgenie.ack', a.id, { agent: { id: 'inv', trusted: false } });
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

describe('auto-ack while on call', () => {
  function withAutoAck(writeKey = 'og-write') {
    const { db, repos, tracker } = testDb();
    const store = new Map<string, string>([[OPSGENIE_READ_KEY, 'og-read']]);
    repos.settings.set('opsgenie_username', ME);
    repos.settings.set('oncall_mode', 'manual');
    repos.settings.set('oncall_manual', '1');
    const order: string[] = [];
    const banners: { title: string; bypassQuiet: boolean }[] = [];
    const inboxNotes: string[] = [];
    let now = Date.now();
    const proposals = new Proposals({
      confirm: yes,
      repos,
      jobs: new Jobs(repos, () => {}),
      tracker,
      notifier: { notify: (n) => (inboxNotes.push(n.title), true) },
      onChanged: () => {},
    });
    const client = new OpsGenieClient({ apiKey: 'og-read', region: 'us', baseUrl: fake.base });
    const monitor: OnCallMonitor = new OnCallMonitor({
      repos,
      secrets: { get: (k: string) => store.get(k) ?? null },
      provider: () => client,
      tracker,
      banner: (n) => banners.push({ title: n.title, bypassQuiet: n.bypassQuiet }),
      onEvent: (e) => order.push(e.name),
      afterPoll: () => order.push(...acker.run().map(() => 'ack')),
      onChanged: () => {},
    });
    registerOnCallExecutors(proposals, {
      repos,
      tracker,
      writer: () => ({ provider: new OpsGenieClient({ apiKey: writeKey, region: 'us', baseUrl: fake.base, writeWaitMs: 2000 }), user: ME }),
      refresh: (id) => monitor.refresh(id),
      report: (p, o) => o.error && banners.push({ title: `Failed: ${p.title}`, bypassQuiet: true }),
    });
    const acker = new AutoAcker({
      repos,
      writes: new OnCallWrites(proposals, repos),
      onCall: () => monitor.onCall.onCall,
      banner: (n) => banners.push({ title: n.title, bypassQuiet: n.bypassQuiet }),
      onChanged: () => {},
      now: () => now,
    });
    const count = (k: string) => eventCount(db, k);
    return { db, repos, monitor, acker, order, banners, inboxNotes, count, setNow: (t: number) => (now = t) };
  }

  it('is off until opsgenie.auto_ack is raised (Observe by default)', async () => {
    const { monitor, acker } = withAutoAck();
    await monitor.poll();
    const a = fake.addAlert({ message: 'm', owner: ME, priority: 'P2' });
    await monitor.poll();
    await acker.idle();
    expect(fake.get(a.id).acknowledged).toBe(false);
  });

  it('acknowledges on the poll that first sees the alert, before any event goes out, as me, without an Inbox item', async () => {
    const { db, repos, monitor, acker, order, inboxNotes, count } = withAutoAck();
    repos.autonomy.set('opsgenie.auto_ack', 'act_and_report');
    await monitor.poll();
    const a = fake.addAlert({ message: 'DB down', owner: ME, priority: 'P1' });
    await monitor.poll();
    expect(order).toEqual(['ack', 'alert.opened']);
    await acker.idle();
    expect(fake.get(a.id)).toMatchObject({ acknowledged: true, report: { acknowledgedBy: ME } });
    // A plain ack as me: no note, and the request source is me, not Brian.
    expect(fake.get(a.id).notes).toEqual([]);
    expect(fake.state.requests[Object.keys(fake.state.requests).at(-1)!]).toMatchObject({ source: ME, user: ME });
    expect(repos.alerts.get(a.id)).toMatchObject({ acknowledged: true });
    expect(repos.alerts.get(a.id)!.autoAckedAt).toBeGreaterThan(0);
    expect(db.prepare("SELECT actor, result FROM audit_log WHERE task_kind = 'opsgenie.auto_ack'").get() as { actor: string; result: string }).toEqual({
      actor: 'agent',
      result: 'ok',
    });
    expect(count('alert_acked')).toBe(1);
    expect(inboxNotes).toEqual([]);
    // Nothing more to do on the next poll.
    await monitor.poll();
    await acker.idle();
    expect(fake.state.calls.filter((c: { path: string }) => c.path.endsWith('/acknowledge'))).toHaveLength(1);
  });

  it('does nothing off call', async () => {
    const { repos, monitor, acker } = withAutoAck();
    repos.autonomy.set('opsgenie.auto_ack', 'act_and_report');
    repos.settings.set('oncall_manual', '0');
    await monitor.poll();
    const a = fake.addAlert({ message: 'm', owner: ME, priority: 'P1' });
    await monitor.poll();
    await acker.idle();
    expect(fake.get(a.id).acknowledged).toBe(false);
  });

  it('retries a failed ack every poll and warns (through quiet hours) 3 minutes after the alert fired', async () => {
    const { repos, monitor, acker, banners, setNow } = withAutoAck('og-read'); // a key without write rights
    repos.autonomy.set('opsgenie.auto_ack', 'act_and_report');
    await monitor.poll();
    const a = fake.addAlert({ message: 'DB down', owner: ME, priority: 'P1' });
    await monitor.poll();
    await acker.idle();
    await monitor.poll();
    await acker.idle();
    const tries = fake.state.calls.filter((c: { path: string }) => c.path.endsWith('/acknowledge')).length;
    expect(tries).toBe(2);
    expect(fake.get(a.id).acknowledged).toBe(false);
    expect(banners.filter((b) => b.title.startsWith('Failed: Auto-acknowledge'))).toHaveLength(2);
    setNow(fake.get(a.id).createdAt + 3 * 60_000 + 1000);
    await monitor.poll();
    await acker.idle();
    const warn = banners.find((b) => b.title === `Acknowledge P1 #${a.tinyId} now`);
    expect(warn).toMatchObject({ bypassQuiet: true });
  });
});

describe('incidents', () => {
  it('fingerprints alerts that are the same thing alike', () => {
    const f = (message: string, source = 'node-exporter') => alertFingerprint({ message, source });
    expect(f('Disk 91% on batch-7')).toBe(f('Disk 93.5% on batch-12'));
    expect(f('Pod api-7f9c8d6b5-x2x on 10.0.3.17:8080 OOMKilled')).toBe(f('Pod api-5d4c3b2a1-q9q on 10.0.9.2:8080 OOMKilled'));
    expect(f('Job 4f1d2c3a-1111-2222-3333-444455556666 failed')).toBe(f('Job 9e8d7c6b-aaaa-bbbb-cccc-ddddeeeeffff failed'));
    expect(f('Disk 91% on batch-7')).not.toBe(f('Memory 91% on batch-7'));
    expect(f('Disk 91% on batch-7', 'datadog')).not.toBe(f('Disk 91% on batch-7'));
  });

  it('groups lookalike alerts in the window into one incident and resolves it when they all close', async () => {
    const { repos, monitor, events } = setup();
    await monitor.poll();
    const ids = Array.from(
      { length: 20 },
      (_, i) => fake.addAlert({ message: `Disk ${80 + i}% on batch-${i}`, source: 'node-exporter', owner: ME, priority: i === 7 ? 'P1' : 'P3' }).id,
    );
    const other = fake.addAlert({ message: 'Payments 5xx above 2%', owner: ME, priority: 'P2' });
    await monitor.poll();
    const incs = new Set(ids.map((id) => repos.alerts.get(id)!.incidentId));
    expect(incs.size).toBe(1);
    const inc = repos.incidents.get([...incs][0]!)!;
    expect(inc).toMatchObject({ alertCount: 20, priority: 'P1', status: 'open' });
    expect(repos.alerts.get(other.id)!.incidentId).not.toBe(inc.id);
    expect(events.filter((e) => e.name === 'alert.opened').every((e) => !!e.payload.incidentId)).toBe(true);
    for (const id of ids) fake.closeAlert(id);
    await monitor.poll();
    expect(repos.incidents.get(inc.id)!.status).toBe('resolved');
    // The same thing coming back later (within the window) reopens the incident.
    const again = fake.addAlert({ message: 'Disk 99% on batch-3', source: 'node-exporter', owner: ME, priority: 'P3' });
    await monitor.poll();
    expect(repos.alerts.get(again.id)!.incidentId).toBe(inc.id);
    expect(repos.incidents.get(inc.id)).toMatchObject({ status: 'open', alertCount: 21 });
  });
});

describe('stale alert proposals', () => {
  it('are retired when the alert is acknowledged (acks) or closes (all)', async () => {
    const { repos, monitor, tracker } = setup();
    const { OnCall } = await import('../src/main/oncall/oncall');
    const proposals = new Proposals({ confirm: yes, repos, jobs: new Jobs(repos, () => {}), tracker, onChanged: () => {} });
    registerOnCallExecutors(proposals, {
      repos,
      writer: () => {
        throw new Error('no writes here');
      },
      refresh: async () => {},
    });
    const writes = new OnCallWrites(proposals, repos);
    const oncall = new OnCall({ repos, secrets: { get: () => null, set: () => {}, delete: () => {} }, monitor, reschedule: () => {}, onChanged: () => {} });
    await monitor.poll();
    const a = fake.addAlert({ message: 'm', owner: ME, priority: 'P2' });
    await monitor.poll();
    repos.autonomy.set('opsgenie.ack', 'propose');
    repos.autonomy.set('opsgenie.note', 'propose');
    const ack = await writes.propose('opsgenie.ack', a.id, { agent: { id: 'x', trusted: false } });
    const note = await writes.propose('opsgenie.note', a.id, { note: 'hi', agent: { id: 'x', trusted: false } });
    fake.ack(a.id, 'someone@example.com');
    await monitor.poll();
    expect(oncall.sweepProposals()).toBe(1);
    expect(repos.proposals.get(ack.proposal.id)).toMatchObject({ status: 'rejected', errorText: 'The alert is already acknowledged' });
    expect(repos.proposals.get(note.proposal.id)!.status).toBe('proposed');
    fake.closeAlert(a.id);
    await monitor.poll();
    expect(oncall.sweepProposals()).toBe(1);
    expect(repos.proposals.get(note.proposal.id)).toMatchObject({ status: 'rejected', errorText: 'The alert closed' });
  });
});
