import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AwsEnv } from '@shared/oncall';
import { CloudWatchSource, isSsoExpired, listAwsProfileDetails, listAwsProfiles } from '../src/main/oncall/logs/cloudwatch';
import { NewRelicSource } from '../src/main/oncall/logs/newrelic';
import { AlertLogSource } from '../src/main/oncall/logs/alertLogs';
import { LOG_RESULT_CHARS, truncateResult } from '../src/main/oncall/logs/types';
import { ToolRegistry, type ToolCtx } from '../src/main/tools/registry';
import { testDb } from './helpers/db';
// @ts-expect-error plain .mjs test fixtures
import { awsFiles, startFakeAws } from '../e2e/fakes/fake-aws.mjs';
// @ts-expect-error plain .mjs test fixtures
import { startFakeNewRelic } from '../e2e/fakes/fake-newrelic.mjs';

const ctx: ToolCtx = { source: 'agent', conversationId: null };
const ENV_KEYS = [
  'HOME',
  'AWS_CONFIG_FILE',
  'AWS_SHARED_CREDENTIALS_FILE',
  'AWS_ENDPOINT_URL_CLOUDWATCH_LOGS',
  'AWS_ENDPOINT_URL_CLOUDWATCH',
  'AWS_PROFILE',
  'AWS_ACCESS_KEY_ID',
  'AWS_SECRET_ACCESS_KEY',
  'AWS_SESSION_TOKEN',
];

describe('CloudWatch log source (real AWS SDK against e2e/fakes/fake-aws.mjs)', () => {
  let fake: Awaited<ReturnType<typeof startFakeAws>>;
  let home: string;
  const saved: Record<string, string | undefined> = {};
  const logins: [string, boolean][] = [];
  const envs: AwsEnv[] = [
    { label: 'prod', profile: 'fake-static', region: 'us-east-1' },
    { label: 'stage', profile: 'fake-sso', region: 'us-east-1' },
  ];
  let reg: ToolRegistry;
  let cw: CloudWatchSource;

  beforeAll(async () => {
    for (const k of ENV_KEYS) saved[k] = process.env[k];
    for (const k of ['AWS_PROFILE', 'AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN']) delete process.env[k];
    fake = await startFakeAws();
    home = mkdtempSync(join(tmpdir(), 'brian-aws-'));
    Object.assign(process.env, awsFiles(home), { AWS_ENDPOINT_URL_CLOUDWATCH_LOGS: fake.base, AWS_ENDPOINT_URL_CLOUDWATCH: fake.base });
    const now = Date.now();
    fake.addLogs('/app/orders', [
      { timestamp: now - 30 * 60_000, message: 'INFO started' },
      { timestamp: now - 10 * 60_000, message: 'ERROR db timeout after 30s' },
      { timestamp: now - 5 * 60_000, message: 'ERROR db timeout after 30s' },
      { timestamp: now - 300 * 60_000, message: 'ERROR long ago' },
    ]);
    fake.addLogs('/app/payments', [{ timestamp: now - 60_000, message: 'WARN slow' }]);
    fake.addMetric('AWS/RDS', 'CPUUtilization', [
      { t: now - 20 * 60_000, v: 35 },
      { t: now - 10 * 60_000, v: 97.5 },
    ]);
    reg = new ToolRegistry();
    cw = new CloudWatchSource({ envs: () => envs, onLogin: (e, n) => logins.push([e.label, n]), pollMs: 10 });
    for (const t of cw.tools()) reg.register(t);
  });
  afterAll(() => {
    fake.close();
    cw.reset();
    for (const k of ENV_KEYS)
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    rmSync(home, { recursive: true, force: true });
  });

  it('lists the profiles in ~/.aws (config and credentials), nothing hardcoded', () => {
    expect(listAwsProfiles()).toEqual(['fake-sso', 'fake-static']);
  });

  it("reads each profile's region from ~/.aws/config (the sso-session's sso_region is not a profile region)", () => {
    expect(listAwsProfileDetails()).toEqual([
      { name: 'fake-sso', region: 'us-east-1' },
      { name: 'fake-static', region: 'us-east-1' },
    ]);
  });

  it('filters log events in a window with a pattern', async () => {
    const r = await reg.call('cw_filter_logs', { env: 'prod', logGroup: '/app/orders', pattern: 'ERROR', startMin: 60 }, ctx);
    expect(r.isError).toBe(false);
    expect(r.output).toMatch(/^2 event\(s\) in \/app\/orders \(prod\) from 60 to 0 min ago matching "ERROR":/);
    expect(r.output).toContain('ERROR db timeout after 30s');
    expect(r.output).not.toContain('long ago');
    const call = fake.state.calls.find((c: { target: string }) => c.target === 'Logs_20140328.FilterLogEvents');
    expect(call.body).toMatchObject({ logGroupName: '/app/orders', filterPattern: 'ERROR' });
  });

  it('runs a Logs Insights query and waits for it to complete', async () => {
    const r = await reg.call(
      'cw_insights_query',
      { env: 'prod', logGroups: ['/app/orders'], query: 'fields @timestamp, @message | filter @message like /timeout/', startMin: 60 },
      ctx,
    );
    expect(r.isError).toBe(false);
    expect(r.output).toMatch(/^2 row\(s\) from \/app\/orders \(prod\)/);
    expect(r.output).not.toContain('@ptr');
    const start = fake.state.calls.find((c: { target: string }) => c.target === 'Logs_20140328.StartQuery');
    expect(Number.isInteger(start.body.startTime) && start.body.startTime < 2e10).toBe(true); // seconds, not ms
  });

  it('reads a metric over a window', async () => {
    const r = await reg.call(
      'cw_metric',
      { env: 'prod', namespace: 'AWS/RDS', metric: 'CPUUtilization', dimensions: { DBInstanceIdentifier: 'orders' }, stat: 'Maximum', startMin: 30 },
      ctx,
    );
    expect(r.isError).toBe(false);
    expect(r.output).toContain('AWS/RDS CPUUtilization (DBInstanceIdentifier=orders) Maximum per 60 s in prod, 2 point(s)');
    expect(r.output).toContain(' 97.5');
  });

  it('lists log groups by prefix', async () => {
    const r = await reg.call('cw_list_log_groups', { env: 'prod', prefix: '/app/' }, ctx);
    expect(r.output).toBe('- /app/orders (retention 30 d)\n- /app/payments (retention 30 d)');
  });

  it('an expired SSO session returns needs_login, reports it once, and nothing crashes', async () => {
    const r = await reg.call('cw_filter_logs', { env: 'stage', logGroup: '/app/orders', startMin: 60 }, ctx);
    expect(r.isError).toBe(true);
    expect(r.output).toMatch(/^needs_login: .*aws sso login --profile fake-sso/);
    expect(logins).toContainEqual(['stage', true]);
    expect(cw.health()).toMatchObject({ health: 'needs_login' });
    expect(cw.envHealth().find((e) => e.label === 'stage')).toMatchObject({ health: 'needs_login' });
  });

  it('refuses unknown environments and names the configured ones', async () => {
    const r = await reg.call('cw_list_log_groups', { env: 'qa' }, ctx);
    expect(r).toMatchObject({ isError: true });
    expect(r.output).toContain('Configured: prod, stage');
  });

  it('recognises the SDK SSO messages', () => {
    expect(
      isSsoExpired(
        new Error(
          "The SSO session token associated with profile=x was not found or is invalid. To refresh this SSO session run 'aws sso login' with the corresponding profile.",
        ),
      ),
    ).toBe(true);
    expect(isSsoExpired(new Error('AccessDeniedException: not authorized'))).toBe(false);
  });
});

describe('New Relic log source (e2e/fakes/fake-newrelic.mjs)', () => {
  let fake: Awaited<ReturnType<typeof startFakeNewRelic>>;
  let key = 'NRAK-FAKE';
  let reg: ToolRegistry;
  let nr: NewRelicSource;
  beforeAll(async () => {
    fake = await startFakeNewRelic();
    fake.state.nrql = {
      TransactionError: [{ 'error.class': 'TimeoutError', count: 12 }],
      NrAiIncident: [
        {
          timestamp: Date.now() - 60_000,
          incidentId: 7,
          event: 'open',
          priority: 'critical',
          title: 'orders error rate',
          conditionName: 'Error rate',
          policyName: 'Orders',
          'entity.name': 'orders-api',
        },
      ],
    };
    fake.state.entities = [
      {
        guid: 'G1',
        name: 'orders-api',
        entityType: 'APM_APPLICATION_ENTITY',
        domain: 'APM',
        type: 'APPLICATION',
        accountId: 111,
        alertSeverity: 'CRITICAL',
        reporting: true,
        permalink: 'x',
      },
    ];
    nr = new NewRelicSource({ settings: () => ({ region: 'us', accountIds: [111] }), apiKey: () => key, url: fake.url });
    reg = new ToolRegistry();
    for (const t of nr.tools()) reg.register(t);
  });
  afterAll(() => fake.close());

  it('runs NRQL in a configured account', async () => {
    const r = await reg.call('nr_nrql', { accountId: 111, nrql: 'SELECT count(*) FROM TransactionError FACET error.class SINCE 30 minutes ago' }, ctx);
    expect(r.isError).toBe(false);
    expect(r.output).toContain('1 row(s) from account 111');
    expect(r.output).toContain('"error.class":"TimeoutError"');
    expect(fake.state.calls.at(-1)).toMatchObject({ kind: 'nrql', accountId: 111 });
  });

  it('refuses accounts that are not configured, and surfaces NRQL errors', async () => {
    expect((await reg.call('nr_nrql', { accountId: 222, nrql: 'SELECT 1 FROM X' }, ctx)).output).toMatch(/not one of the configured/);
    const bad = await reg.call('nr_nrql', { accountId: 111, nrql: 'SELEKT nonsense' }, ctx);
    expect(bad).toMatchObject({ isError: true });
    expect(bad.output).toContain('NRQL Syntax Error');
  });

  it('searches entities and lists recent incidents', async () => {
    expect((await reg.call('nr_entity_search', { name: 'orders' }, ctx)).output).toContain('orders-api [APM/APPLICATION] account 111 · CRITICAL');
    // A name cannot end the string it is put in: its quotes and backslashes are escaped.
    await reg.call('nr_entity_search', { name: "x\\' OR type = 'HOST" }, ctx);
    expect(fake.state.calls.at(-1).q).toBe("name LIKE '%x\\\\\\' OR type = \\'HOST%'");
    const inc = await reg.call('nr_recent_incidents', { accountId: 111, minutes: 60 }, ctx);
    expect(inc.output).toContain('open critical #7 orders error rate · Error rate / Orders · orders-api');
    expect(fake.state.calls.at(-1).nrql).toMatch(/FROM NrAiIncident SINCE 60 minutes ago/);
  });

  it('a refused key marks New Relic as needing a new key', async () => {
    key = 'NRAK-WRONG';
    const r = await reg.call('nr_nrql', { accountId: 111, nrql: 'SELECT 1 FROM X' }, ctx);
    expect(r.output).toMatch(/refused the User API key/);
    expect(nr.health()).toMatchObject({ health: 'needs_login' });
    key = 'NRAK-FAKE';
    expect(await nr.check()).toMatchObject({ health: 'ok' });
  });
});

describe('OpsGenie notes and logs as a log source', () => {
  it('reads Brian’s copy of an alert’s notes and log', async () => {
    const { repos } = testDb();
    repos.alerts.upsert({
      id: 'A1',
      tinyId: '5',
      alias: null,
      message: 'm',
      description: null,
      priority: 'P2',
      status: 'open',
      acknowledged: false,
      acknowledgedBy: null,
      owner: null,
      responders: [],
      tags: [],
      source: null,
      details: {},
      entity: null,
      count: 1,
      scope: 'mine',
      createdAt: 1,
      updatedAt: 1,
    });
    repos.alertNotes.replace('A1', [{ offset: '1', owner: 'bob', note: 'restarted the pod', createdAt: Date.UTC(2026, 0, 1) }]);
    const reg = new ToolRegistry();
    for (const t of new AlertLogSource({ repos, health: () => ({ health: 'ok', detail: null }) }).tools()) reg.register(t);
    expect((await reg.call('alert_notes', { alertId: 'A1' }, ctx)).output).toBe('2026-01-01T00:00:00.000Z bob: restarted the pod');
    expect((await reg.call('alert_logs', { alertId: 'A1' }, ctx)).output).toBe('No activity log for #5.');
  });
});

it('cuts long results at 20k characters with a note', () => {
  const out = truncateResult('x'.repeat(LOG_RESULT_CHARS + 10));
  expect(out.length).toBeLessThan(LOG_RESULT_CHARS + 120);
  expect(out).toMatch(/truncated: 10 more characters/);
});
