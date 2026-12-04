import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { JsmOpsClient, normalizeSite } from '../src/main/oncall/providers/jsm';
import { ATLASSIAN_TOKEN_KEY, OPSGENIE_READ_KEY, OnCallMonitor, readOnCallSettings, resolveQuery } from '../src/main/oncall/monitor';
import { OnCallError } from '../src/main/oncall/providers/types';
import { DEFAULT_ALERT_QUERY } from '../src/shared/oncall';
import { testDb } from './helpers/db';
// @ts-expect-error plain .mjs test fixture
import { startFakeOpsGenie } from '../e2e/fakes/fake-opsgenie.mjs';

type Fake = Awaited<ReturnType<typeof startFakeOpsGenie>>;
const ME = 'me@example.com';
const MY_ID = '5b10a2844c20165700ede21f';

let fake: Fake;
beforeEach(async () => {
  fake = await startFakeOpsGenie();
});
afterEach(() => fake.close());

const client = (token = 'atl-token') =>
  new JsmOpsClient({ site: 'acme.atlassian.net', email: ME, token, apiBase: fake.base, siteBase: fake.base, writeWaitMs: 3000 });

describe('Atlassian site input', () => {
  it('takes a host or a pasted URL', () => {
    expect(normalizeSite('acme.atlassian.net')).toBe('acme.atlassian.net');
    expect(normalizeSite(' https://Acme.atlassian.net/jira/ops/alerts?x=1 ')).toBe('acme.atlassian.net');
    expect(normalizeSite('not a site')).toBeNull();
    expect(normalizeSite('acme')).toBeNull();
  });
});

describe('Jira Service Management Operations client', () => {
  it('lists my alerts with the OpsGenie query syntax, as the same alert shape', async () => {
    const a = fake.addAlert({ message: 'DB CPU high', priority: 'P2', owner: ME, tags: ['db'], details: { cluster: 'orders' }, alias: 'db-cpu' });
    fake.addAlert({ message: 'Not mine', owner: 'other@example.com' });
    const c = client();
    const list = await c.listOpenAlerts(resolveQuery(DEFAULT_ALERT_QUERY, ME));
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({
      id: a.id,
      message: 'DB CPU high',
      priority: 'P2',
      status: 'open',
      acknowledged: false,
      owner: ME,
      tags: ['db'],
      details: { cluster: 'orders' },
      alias: 'db-cpu',
    });
    // The cloud id came from the site, and every API call used my email + token.
    expect(fake.state.calls.some((x: { path: string }) => x.path === `/jsm/ops/api/fake-cloud-id/v1/alerts`)).toBe(true);
    expect(fake.state.calls.filter((x: { path: string }) => x.path.startsWith('/jsm/')).every((x: { key?: string }) => x.key === `basic:${ME}`)).toBe(true);
    const d = await c.getAlert(a.id);
    expect(d).toMatchObject({ details: { cluster: 'orders' }, acknowledgedBy: null });
    expect(await c.getAlert('nope')).toBeNull();
    expect(c.alertUrl(a.id)).toBeNull(); // test bases: no web links
    expect(new JsmOpsClient({ site: 'acme.atlassian.net', email: ME, token: 't' }).alertUrl('x1')).toBe('https://acme.atlassian.net/jira/ops/alerts/x1');
  });

  it('acknowledges, notes and closes as me (account ids shown as emails)', async () => {
    const a = fake.addAlert({ message: 'Disk full', owner: ME });
    const c = client();
    expect(await c.ack(a.id, { user: ME })).toMatchObject({ done: true });
    expect(fake.get(a.id)).toMatchObject({ acknowledged: true, report: { acknowledgedBy: ME } });
    const acked = await c.getAlert(a.id);
    expect(acked).toMatchObject({ acknowledgedBy: ME, alert: { acknowledged: true, status: 'open' } });
    expect(await c.addNote(a.id, { user: ME, note: 'Looking at the disk.' })).toMatchObject({ done: true });
    const notes = await c.getNotes(a.id);
    expect(notes.at(-1)).toMatchObject({ note: 'Looking at the disk.', owner: ME });
    expect((await c.getLogs(a.id)).map((l) => l.log)).toContain(`Alert acknowledged by ${ME}`);
    await c.close(a.id, { user: ME, note: 'Freed space.' });
    expect(fake.get(a.id).status).toBe('closed');
    expect((await c.getAlert(a.id))!.alert.status).toBe('closed');
    // Nothing written names Brian.
    expect(JSON.stringify(fake.get(a.id)).toLowerCase()).not.toContain('brian');
  });

  it('knows whether I am on call from my schedules, and until when', async () => {
    const c = client();
    fake.setOnCall(ME, true, { schedule: 'Platform Primary', hours: 4 });
    fake.setOnCall('other@example.com', true, { schedule: 'Someone else' });
    const on = await c.onCall(ME, []);
    expect(on.onCall).toBe(true);
    expect(on.schedules).toEqual([{ id: expect.any(String), name: 'Platform Primary', onCall: true }]);
    expect(on.until! - Date.now()).toBeGreaterThan(3.9 * 3_600_000);
    fake.setOnCall(ME, false, { schedule: 'Platform Primary' });
    const named = await c.onCall(ME, ['platform primary']);
    expect(named).toMatchObject({ onCall: false, until: null });
    await expect(c.onCall(ME, ['Nope'])).rejects.toThrow(/No schedule named "Nope"/);
    // Schedules are found by my account id.
    expect(fake.state.calls.some((x: { path: string }) => x.path === '/rest/api/3/myself')).toBe(true);
    expect(MY_ID).toHaveLength(24);
  });

  it('a wrong token says to use a classic token; throttling backs off', async () => {
    await expect(client('wrong').listOpenAlerts('status:open')).rejects.toMatchObject({ kind: 'auth', message: expect.stringMatching(/classic API token/) });
    const c = client();
    await c.prepare();
    fake.state.throttleNext = 1;
    const err = await c.listOpenAlerts('status:open').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(OnCallError);
    expect(err).toMatchObject({ kind: 'throttled', retryAfterMs: 1000 });
  });
});

describe('the Atlassian connection in settings and the monitor', () => {
  it('is the default for new installs, connected once site, email and token are set; an existing OpsGenie key keeps OpsGenie', () => {
    const { repos } = testDb();
    const store = new Map<string, string>();
    const secrets = { get: (k: string) => store.get(k) ?? null };
    expect(readOnCallSettings(repos, secrets)).toMatchObject({ connection: 'atlassian', connected: false });
    repos.settings.set('atlassian_site', 'acme.atlassian.net');
    repos.settings.set('opsgenie_username', ME);
    expect(readOnCallSettings(repos, secrets).connected).toBe(false);
    store.set(ATLASSIAN_TOKEN_KEY, 'atl-token');
    expect(readOnCallSettings(repos, secrets)).toMatchObject({ connection: 'atlassian', connected: true, hasAtlassianToken: true });
    const other = testDb().repos;
    expect(readOnCallSettings(other, { get: (k: string) => (k === OPSGENIE_READ_KEY ? 'og-read' : null) })).toMatchObject({
      connection: 'opsgenie',
      connected: true,
    });
  });

  it('polls my alerts and finds me on call through my Atlassian account', async () => {
    const { repos } = testDb();
    repos.settings.set('atlassian_site', 'acme.atlassian.net');
    repos.settings.set('opsgenie_username', ME);
    const store = new Map<string, string>([[ATLASSIAN_TOKEN_KEY, 'atl-token']]);
    const c = client();
    const monitor = new OnCallMonitor({
      repos,
      secrets: { get: (k) => store.get(k) ?? null },
      provider: (s) => (s.connection === 'atlassian' ? c : null),
      banner: () => {},
      onEvent: () => {},
      onChanged: () => {},
    });
    fake.setOnCall(ME, true, { schedule: 'Primary' });
    await monitor.poll();
    expect(monitor.state).toMatchObject({ health: 'ok' });
    expect(monitor.onCall).toMatchObject({ onCall: true, source: 'schedule' });
    const a = fake.addAlert({ message: 'Queue depth high', owner: ME, priority: 'P2' });
    await monitor.poll();
    expect(repos.alerts.get(a.id)).toMatchObject({ message: 'Queue depth high', scope: 'mine', owner: ME });
    expect(await monitor.testQuery(DEFAULT_ALERT_QUERY)).toMatchObject({ count: 1 });
  });
});
