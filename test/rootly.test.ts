import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { RootlyClient, parseRootlyQuery, urgencyToPriority } from '../src/main/oncall/providers/rootly';
import { OPSGENIE_READ_KEY, OnCallMonitor, ROOTLY_TOKEN_KEY, meOf, readOnCallSettings, resolveQuery } from '../src/main/oncall/monitor';
import { OnCall } from '../src/main/oncall/oncall';
import { OnCallError } from '../src/main/oncall/providers/types';
import { DEFAULT_ALERT_QUERY, DEFAULT_ROOTLY_QUERY } from '../src/shared/oncall';
import { testDb } from './helpers/db';
// @ts-expect-error plain .mjs test fixture
import { startFakeOpsGenie } from '../e2e/fakes/fake-opsgenie.mjs';

type Fake = Awaited<ReturnType<typeof startFakeOpsGenie>>;
const ME = 'me@example.com';

let fake: Fake;
beforeEach(async () => {
  fake = await startFakeOpsGenie();
});
afterEach(() => fake.close());

const client = (token = 'rootly-token') => new RootlyClient({ token, baseUrl: fake.base });

describe('Rootly urgencies and filters', () => {
  it('maps urgencies to P1–P5', () => {
    expect(['Critical', 'High', 'Medium', 'Low', 'Info', 'P2 - urgent', 'SEV0', 'sev 2', 'Whatever'].map(urgencyToPriority)).toEqual([
      'P1',
      'P2',
      'P3',
      'P4',
      'P5',
      'P2',
      'P1',
      'P3',
      'P3',
    ]);
  });

  it('reads Brian’s query syntax as filters; refuses what Rootly filtering can’t do', () => {
    expect(parseRootlyQuery(resolveQuery(DEFAULT_ALERT_QUERY, ME))).toMatchObject({ open: true, notified: [ME, ME] });
    expect(parseRootlyQuery('status: open AND (teams: "Growth" OR teams: OPS) AND urgency:High')).toMatchObject({
      teams: ['Growth', 'OPS'],
      priorities: ['High'],
    });
    expect(parseRootlyQuery('status:acknowledged')).toMatchObject({ acknowledged: true });
    expect(() => parseRootlyQuery('teams:A OR services:B')).toThrow(/OR between different fields/);
    expect(() => parseRootlyQuery('status:closed')).toThrow(/only lists open alerts/);
    expect(() => parseRootlyQuery('foo:bar')).toThrow(/not a field/);
    expect(() => parseRootlyQuery('NOT teams:A')).toThrow(OnCallError);
  });

  it('a quoted value may hold spaces, and a user name cannot end its own quotes to add terms', () => {
    expect(parseRootlyQuery('status:open AND teams:"Platform Team"')).toMatchObject({ teams: ['Platform Team'] });
    const name = 'erin" OR teams:"Other\\';
    const query = resolveQuery('status:open AND notified:<me>', name);
    expect(query).toBe('status:open AND notified:"erin\\" OR teams:\\"Other\\\\"');
    expect(parseRootlyQuery(query)).toMatchObject({ notified: [name], teams: [] });
  });
});

describe('Rootly client', () => {
  it('lists the open alerts that notified me, or my team’s, as Brian’s alert shape', async () => {
    const mine = fake.addAlert({ message: 'Checkout 5xx above 2%', priority: 'P2', owner: ME, teams: ['Growth'], tags: ['checkout'], alias: 'checkout-5xx' });
    const teamOnly = fake.addAlert({ message: 'Queue lag on signups', priority: 'P3', recipients: ['other@example.com'], teams: ['Growth'] });
    fake.addAlert({ message: 'Other team', priority: 'P1', recipients: ['other@example.com'], teams: ['Payments'] });
    const closed = fake.addAlert({ message: 'Old', owner: ME, teams: ['Growth'] });
    fake.closeAlert(closed.id);
    const c = client();
    const list = await c.listOpenAlerts(resolveQuery(DEFAULT_ROOTLY_QUERY, 'me'));
    expect(list.map((a) => a.id)).toEqual([mine.id]);
    expect(list[0]).toMatchObject({
      message: 'Checkout 5xx above 2%',
      priority: 'P2',
      status: 'open',
      acknowledged: false,
      alias: 'checkout-5xx',
      tags: ['checkout'],
      details: { urgency: 'High', teams: 'Growth' },
    });
    // By email works too (the OpsGenie-style default).
    expect((await c.listOpenAlerts(resolveQuery(DEFAULT_ALERT_QUERY, ME))).map((a) => a.id)).toEqual([mine.id]);
    const team = await c.listOpenAlerts('status:open AND teams:"Growth"');
    expect(team.map((a) => a.id).sort()).toEqual([mine.id, teamOnly.id].sort());
    expect(fake.state.calls.filter((x: { path: string }) => x.path.startsWith('/v1/')).every((x: { key?: string }) => x.key === `rootly:${ME}`)).toBe(true);
    expect(await c.getAlert('nope')).toBeNull();
  });

  it('reads every page (Rootly caps the page size) and finds team alerts attached by id or paged through the team’s escalation policy', async () => {
    fake.state.rootlyMaxPage = 10;
    fake.state.rootlyPolicies = { 'ep-growth': ['Growth'] };
    const named = Array.from({ length: 27 }, (_, i) =>
      fake.addAlert({ message: `Alarm ${i}`, priority: 'P4', recipients: ['x@example.com'], teams: ['Growth'] }),
    );
    const byId = fake.addAlert({ message: 'Attached by id only', recipients: ['x@example.com'], teams: ['Growth'], teamIdsOnly: true });
    const byPolicy = fake.addAlert({ message: 'Paged through the escalation policy', recipients: ['x@example.com'], policy: 'ep-growth' });
    fake.addAlert({ message: 'Another team', recipients: ['x@example.com'], teams: ['Payments'] });
    for (let i = 0; i < 15; i++) fake.addAlert({ message: `Other ${i}`, recipients: ['x@example.com'], teams: ['Payments'] });
    const team = await client().listOpenAlerts('status:open AND teams:"Growth"');
    expect(team).toHaveLength(29);
    expect(team.map((a) => a.id)).toEqual(expect.arrayContaining([...named.map((a) => a.id), byId.id, byPolicy.id]));
    expect(fake.state.calls.filter((x: { path: string }) => x.path === '/v1/alerts').length).toBe(5); // 45 alerts, 10 a page
  });

  it('a team or policy lookup that fails fails the query and is asked again; a deleted policy has no teams', async () => {
    fake.state.rootlyPolicies = { 'ep-growth': ['Growth'] };
    const byId = fake.addAlert({ message: 'Attached by id only', recipients: ['x@example.com'], teams: ['Growth'], teamIdsOnly: true });
    const byPolicy = fake.addAlert({ message: 'Paged through the escalation policy', recipients: ['x@example.com'], policy: 'ep-growth' });
    fake.addAlert({ message: 'Its policy was deleted', recipients: ['x@example.com'], policy: 'ep-deleted' });
    let down: RegExp | null = /\/v1\/teams/;
    const fetchImpl = ((url, init) => (down?.test(String(url)) ? Promise.resolve(new Response('{}', { status: 503 })) : fetch(url, init))) as typeof fetch;
    const c = new RootlyClient({ token: 'rootly-token', baseUrl: fake.base, fetchImpl });
    const query = 'status:open AND teams:"Growth"';
    await expect(c.listOpenAlerts(query)).rejects.toBeInstanceOf(OnCallError);
    down = /\/v1\/escalation_policies\/ep-growth/;
    await expect(c.listOpenAlerts(query)).rejects.toBeInstanceOf(OnCallError);
    down = null;
    expect((await c.listOpenAlerts(query)).map((a) => a.id).sort()).toEqual([byId.id, byPolicy.id].sort());
  });

  it('reads every page of an alert’s events when Rootly caps the page size', async () => {
    fake.state.rootlyMaxPage = 2;
    const a = fake.addAlert({ message: 'Disk full', owner: ME });
    const c = client();
    for (let i = 1; i <= 5; i++) await c.addNote(a.id, { user: ME, note: `Note ${i}` });
    expect((await c.getNotes(a.id)).map((n) => n.note)).toEqual(['Note 1', 'Note 2', 'Note 3', 'Note 4', 'Note 5']);
  });

  it('acknowledges, notes and resolves as me; reads notes and the activity log', async () => {
    const a = fake.addAlert({ message: 'Disk full', owner: ME, priority: 'P3' });
    const c = client();
    expect(await c.ack(a.id, { user: ME })).toMatchObject({ done: true });
    expect(fake.get(a.id)).toMatchObject({ acknowledged: true, report: { acknowledgedBy: ME } });
    expect(await c.getAlert(a.id)).toMatchObject({ acknowledgedBy: ME, alert: { acknowledged: true, status: 'open' } });
    await c.addNote(a.id, { user: ME, note: 'Rotating logs.' });
    expect((await c.getNotes(a.id)).at(-1)).toMatchObject({ note: 'Rotating logs.', owner: ME });
    expect((await c.getLogs(a.id)).map((l) => l.log).join('\n')).toContain(`Alert acknowledged by ${ME}`);
    await c.close(a.id, { user: ME, note: 'Freed space.' });
    expect(fake.get(a.id).status).toBe('closed');
    expect(JSON.stringify(fake.get(a.id)).toLowerCase()).not.toContain('brian');
  });

  it('knows when I’m on call from my Rootly shifts, and until when', async () => {
    const c = client();
    expect(await c.onCall('me', [])).toMatchObject({ onCall: false, until: null });
    fake.setOnCall(ME, true, { schedule: 'Growth Primary', hours: 6 });
    const on = await c.onCall('me', []);
    expect(on).toMatchObject({ onCall: true, schedules: [{ name: 'Growth Primary', onCall: true }] });
    expect(on.until! - Date.now()).toBeGreaterThan(5.9 * 3_600_000);
    expect((await c.onCall('me', ['Something else'])).onCall).toBe(false);
  });

  it('a bad key and throttling are reported as such', async () => {
    await expect(client('wrong').listOpenAlerts('status:open')).rejects.toMatchObject({ kind: 'auth' });
    const c = client();
    await c.prepare();
    fake.state.throttleNext = 1;
    await expect(c.listOpenAlerts('status:open')).rejects.toMatchObject({ kind: 'throttled' });
  });
});

describe('the Rootly connection in settings and the monitor', () => {
  it('is connected with just the key; "mine" defaults to what notified me; a too-broad "mine" is reset on switching', () => {
    const { repos } = testDb();
    const store = new Map<string, string>();
    const secrets = {
      get: (k: string) => store.get(k) ?? null,
      set: (k: string, v: string) => void store.set(k, v),
      delete: (k: string) => void store.delete(k),
    };
    repos.settings.set('opsgenie_query', 'status: open');
    const oncall = new OnCall({ repos, secrets: secrets as never, monitor: {} as never, reschedule: () => {}, onChanged: () => {} });
    const s = oncall.setSettings({ connection: 'rootly' });
    expect(s).toMatchObject({ connection: 'rootly', connected: false, query: DEFAULT_ROOTLY_QUERY });
    oncall.setSecret('rootly_token', 'rootly-token');
    expect(readOnCallSettings(repos, secrets)).toMatchObject({ connection: 'rootly', connected: true, hasRootlyToken: true });
    expect(meOf({ connection: 'rootly', username: '' })).toBe('me');
    // A team-limited "mine" is kept.
    oncall.setSettings({ connection: 'opsgenie', query: 'status:open AND teams:Growth' });
    expect(oncall.setSettings({ connection: 'rootly' }).query).toBe('status:open AND teams:Growth');
    // An install with an OpsGenie key and no choice stays on OpsGenie.
    expect(readOnCallSettings(testDb().repos, { get: (k) => (k === OPSGENIE_READ_KEY ? 'k' : null) }).connection).toBe('opsgenie');
  });

  it('polls my alerts and finds me on call through Rootly without a username', async () => {
    const { repos } = testDb();
    repos.settings.set('oncall_connection', 'rootly');
    const store = new Map<string, string>([[ROOTLY_TOKEN_KEY, 'rootly-token']]);
    const c = client();
    const monitor = new OnCallMonitor({
      repos,
      secrets: { get: (k) => store.get(k) ?? null },
      provider: (s) => (s.connection === 'rootly' ? c : null),
      banner: () => {},
      onEvent: () => {},
      onChanged: () => {},
    });
    fake.setOnCall(ME, true, { schedule: 'Growth Primary' });
    await monitor.poll();
    expect(monitor.state.health).toBe('ok');
    expect(monitor.onCall).toMatchObject({ onCall: true, source: 'schedule' });
    const a = fake.addAlert({ message: 'Signup form errors', owner: ME, priority: 'P1', teams: ['Growth'] });
    await monitor.poll();
    expect(repos.alerts.get(a.id)).toMatchObject({ message: 'Signup form errors', priority: 'P1', scope: 'mine' });
    expect(await monitor.testQuery(DEFAULT_ROOTLY_QUERY)).toMatchObject({ count: 1 });
  });
});
