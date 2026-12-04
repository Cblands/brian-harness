import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AwsEnv } from '@shared/oncall';
import { AwsCliSource, checkAwsArgs, isCliSsoError } from '../src/main/oncall/logs/awsCli';
import { ToolRegistry, type ToolCtx } from '../src/main/tools/registry';
// @ts-expect-error plain .mjs test fixture
import { awsFiles, startFakeAws } from '../e2e/fakes/fake-aws.mjs';

const ok = (args: string[]) => expect(() => checkAwsArgs(args)).not.toThrow();
const no = (args: string[], why: RegExp) => expect(() => checkAwsArgs(args)).toThrow(why);

const ENVS = [
  { profile: 'prod-ro', region: 'us-east-1' },
  { profile: 'staging-ro', region: 'eu-west-1' },
];

describe('aws_cli: an allowlist of read commands', () => {
  it('allows describe-*, get-*, list-*, the CloudWatch Logs reads and sts get-caller-identity', () => {
    ok(['logs', 'filter-log-events', '--log-group-name', '/app/x', '--filter-pattern', 'ERROR']);
    ok([
      'logs',
      'start-query',
      '--log-group-name',
      '/app/x',
      '--start-time',
      '1',
      '--end-time',
      '2',
      '--query-string',
      'fields @message | filter @message like /ERROR/ | stats count(*) by bin(5m)',
    ]);
    ok(['logs', 'get-query-results', '--query-id', 'q']);
    ok(['logs', 'stop-query', '--query-id', 'q']);
    ok(['logs', 'tail', '/app/x', '--since', '30m']);
    ok(['cloudwatch', 'get-metric-statistics', '--namespace', 'AWS/RDS']);
    ok(['ecs', 'describe-services', '--cluster', 'c', '--services', 's']);
    ok(['ecs', 'list-tasks', '--cluster', 'c']);
    ok(['sts', 'get-caller-identity']);
    // --query is JMESPath: pipes, comparisons and backtick literals belong there.
    ok(['ecs', 'describe-services', '--cluster', 'c', '--services', 's', '--query', 'services[?runningCount < `2`] | [0].deployments']);
    ok(['ec2', 'describe-instances', '--query=Reservations[].Instances[] | length(@)']);
  });

  it('refuses writes: put-*, delete-*, create-*, update-* and anything else not on the list', () => {
    no(['logs', 'put-retention-policy', '--log-group-name', '/app/x', '--retention-in-days', '1'], /isn't allowed/);
    no(['s3api', 'delete-object', '--bucket', 'b', '--key', 'k'], /isn't allowed/);
    no(['ec2', 'create-snapshot', '--volume-id', 'v'], /isn't allowed/);
    no(['ecs', 'update-service', '--cluster', 'c', '--service', 's', '--desired-count', '0'], /isn't allowed/);
    no(['ec2', 'terminate-instances', '--instance-ids', 'i-1'], /isn't allowed/);
    no(['cloudtrail', 'lookup-events', '--max-results', '20'], /isn't allowed/);
    no(['dynamodb', 'batch-get-item'], /isn't allowed/);
    no(['logs', 'test-metric-filter'], /isn't allowed/);
  });

  it('refuses credentials and secrets: sts assume-role, get-secret-value, ssm get-parameter --with-decryption', () => {
    no(['sts', 'assume-role', '--role-arn', 'arn:aws:iam::1:role/admin', '--role-session-name', 'x'], /isn't allowed/);
    no(['sts', 'get-session-token'], /isn't allowed/);
    no(['secretsmanager', 'get-secret-value', '--secret-id', 'x'], /reveal secrets/);
    no(['ssm', 'get-parameter', '--name', 'x', '--with-decryption'], /reveal secrets/);
    no(['ssm', 'describe-parameters', '--with-decryption'], /with-decryption/);
    no(['ecr', 'get-login-password'], /reveal secrets/);
    no(['lambda', 'get-function-configuration', '--function-name', 'f'], /reveal secrets/);
    no(['configure', 'export-credentials'], /isn't allowed/);
    no(['configure', 'list-profiles'], /not available/);
    no(['kms', 'decrypt'], /isn't allowed/);
    no(['kms', 'describe-key', '--key-id', 'k'], /not available/);
    no(['ec2', 'describe-instance-attribute', '--instance-id', 'i-1', '--attribute', 'userData'], /user data/);
    no(['apigateway', 'get-rest-apis', '--include-values'], /include-value/);
  });

  it('refuses shell syntax: a piped command, redirects, substitution', () => {
    no(['logs', 'describe-log-groups', '|', 'grep', 'orders'], /Shell syntax/);
    no(['logs', 'describe-log-groups|grep'], /Shell syntax/);
    no(['logs', 'describe-log-groups', '>', '/tmp/x'], /Shell syntax/);
    no(['logs', 'describe-log-groups', '--log-group-name-prefix', '$(whoami)'], /Shell syntax/);
    no(['logs', 'describe-log-groups', '--log-group-name-prefix', 'x; rm -rf ~'], /Shell syntax/);
    no(['logs', 'describe-log-groups', '&&', 'aws', 'sts', 'assume-role'], /Shell syntax/);
  });

  it('allows --profile / --region only from the configured environments, and always uses --output json', () => {
    expect(checkAwsArgs(['logs', 'describe-log-groups', '--profile', 'staging-ro', '--region=eu-west-1', '--output', 'text', '--limit', '5'], ENVS)).toEqual({
      args: ['logs', 'describe-log-groups', '--limit', '5'],
      profile: 'staging-ro',
      region: 'eu-west-1',
    });
    expect(() => checkAwsArgs(['logs', 'describe-log-groups', '--profile', 'admin'], ENVS)).toThrow(
      /--profile admin isn't one of the configured AWS environments \(prod-ro, staging-ro\)/,
    );
    expect(() => checkAwsArgs(['logs', 'describe-log-groups', '--region', 'ap-south-1'], ENVS)).toThrow(/--region ap-south-1 isn't one/);
    expect(() => checkAwsArgs(['logs', 'describe-log-groups', '--profile'], ENVS)).toThrow(/needs a value/);
  });

  it('refuses flags that change where requests go, read local files or never end', () => {
    no(['logs', 'tail', '/app/x', '--follow'], /--follow/);
    no(['logs', 'filter-log-events', '--endpoint-url=http://evil'], /--endpoint-url/);
    no(['logs', 'filter-log-events', '--cli-input-json', 'file:///etc/passwd'], /--cli-input-json|file/);
    no(['logs', 'filter-log-events', '--log-group-name', 'file://x'], /local files/);
    no(['--debug', 'logs'], /service and the operation/);
  });
  it('recognises the CLI SSO errors', () => {
    expect(isCliSsoError('\nError when retrieving token from sso: Token has expired and refresh failed\n')).toBe(true);
    expect(isCliSsoError('An error occurred (AccessDeniedException) when calling the FilterLogEvents operation')).toBe(false);
  });
});

let installed: boolean;
try {
  execFileSync('aws', ['--version'], { stdio: 'ignore' });
  installed = true;
} catch {
  installed = false;
}

describe.skipIf(!installed)('aws_cli: the real AWS CLI against e2e/fakes/fake-aws.mjs', () => {
  const KEYS = [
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
  const saved: Record<string, string | undefined> = {};
  let fake: Awaited<ReturnType<typeof startFakeAws>>;
  let home: string;
  const logins: [string, boolean][] = [];
  const envs: AwsEnv[] = [
    { label: 'prod', profile: 'fake-static', region: 'us-east-1' },
    { label: 'stage', profile: 'fake-sso', region: 'us-east-1' },
  ];
  const reg = new ToolRegistry();
  const ctx: ToolCtx = { source: 'agent', conversationId: null };
  let src: AwsCliSource;

  beforeAll(async () => {
    for (const k of KEYS) saved[k] = process.env[k];
    fake = await startFakeAws();
    home = mkdtempSync(join(tmpdir(), 'brian-awscli-'));
    // A stray AWS_PROFILE / keys in the environment must not win over the env's profile.
    Object.assign(process.env, awsFiles(home), {
      AWS_ENDPOINT_URL_CLOUDWATCH_LOGS: fake.base,
      AWS_ENDPOINT_URL_CLOUDWATCH: fake.base,
      AWS_PROFILE: 'nope',
      AWS_ACCESS_KEY_ID: 'AKIASTRAY',
    });
    const now = Date.now();
    fake.addLogs('/app/orders', [
      { timestamp: now - 10 * 60_000, message: 'ERROR db timeout' },
      { timestamp: now - 5 * 60_000, message: 'INFO ok' },
    ]);
    fake.addMetric('AWS/RDS', 'CPUUtilization', [{ t: now - 5 * 60_000, v: 88 }]);
    src = new AwsCliSource({ envs: () => envs, shellPath: async () => process.env.PATH ?? '', onLogin: (e, n) => logins.push([e.label, n]) });
    await src.locate();
    for (const t of src.tools()) reg.register(t);
  });
  afterAll(() => {
    fake.close();
    for (const k of KEYS)
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    rmSync(home, { recursive: true, force: true });
  });

  it('runs a read with the env profile and region, JSON output, and the fake sees it', async () => {
    const r = await reg.call(
      'aws_cli',
      {
        env: 'prod',
        args: ['logs', 'filter-log-events', '--log-group-name', '/app/orders', '--filter-pattern', 'ERROR', '--start-time', String(Date.now() - 3_600_000)],
      },
      ctx,
    );
    expect(r.isError).toBe(false);
    expect(r.output).toMatch(/^\$ aws logs filter-log-events .* \[prod\]\n/);
    expect(JSON.parse(r.output.split('\n').slice(1).join('\n')).events.map((e: { message: string }) => e.message)).toEqual(['ERROR db timeout']);
    expect(fake.state.calls.at(-1)).toMatchObject({ target: 'Logs_20140328.FilterLogEvents', body: { logGroupName: '/app/orders', filterPattern: 'ERROR' } });
  });

  it('Logs Insights and metrics work too', async () => {
    const start = await reg.call(
      'aws_cli',
      {
        env: 'prod',
        args: [
          'logs',
          'start-query',
          '--log-group-name',
          '/app/orders',
          '--start-time',
          String(Math.floor(Date.now() / 1000) - 3600),
          '--end-time',
          String(Math.floor(Date.now() / 1000)),
          '--query-string',
          'fields @message | filter @message like /ERROR/',
        ],
      },
      ctx,
    );
    const queryId = JSON.parse(start.output.split('\n').slice(1).join('\n')).queryId;
    await reg.call('aws_cli', { env: 'prod', args: ['logs', 'get-query-results', '--query-id', queryId] }, ctx);
    const done = await reg.call('aws_cli', { env: 'prod', args: ['logs', 'get-query-results', '--query-id', queryId] }, ctx);
    expect(JSON.parse(done.output.split('\n').slice(1).join('\n'))).toMatchObject({ status: 'Complete' });
    const m = await reg.call(
      'aws_cli',
      {
        env: 'prod',
        args: [
          'cloudwatch',
          'get-metric-statistics',
          '--namespace',
          'AWS/RDS',
          '--metric-name',
          'CPUUtilization',
          '--start-time',
          new Date(Date.now() - 3_600_000).toISOString(),
          '--end-time',
          new Date().toISOString(),
          '--period',
          '60',
          '--statistics',
          'Maximum',
        ],
      },
      ctx,
    );
    expect(JSON.parse(m.output.split('\n').slice(1).join('\n')).Datapoints.map((d: { Maximum: number }) => d.Maximum)).toEqual([88]);
    expect(fake.state.calls.at(-1)).toMatchObject({ target: 'GraniteServiceVersion20100801.GetMetricStatistics', body: { Namespace: 'AWS/RDS' } });
  });

  it('an expired SSO session returns needs_login and reports it', async () => {
    const r = await reg.call('aws_cli', { env: 'stage', args: ['logs', 'describe-log-groups'] }, ctx);
    expect(r).toMatchObject({ isError: true });
    expect(r.output).toMatch(/^needs_login: .*aws sso login --profile fake-sso/);
    expect(logins).toContainEqual(['stage', true]);
  });

  it('refused commands never run', async () => {
    const before = fake.state.calls.length;
    const r = await reg.call('aws_cli', { env: 'prod', args: ['logs', 'delete-log-group', '--log-group-name', '/app/orders'] }, ctx);
    expect(r.output).toMatch(/isn't allowed/);
    const piped = await reg.call('aws_cli', { env: 'prod', args: ['logs', 'describe-log-groups', '|', 'sh'] }, ctx);
    expect(piped.output).toMatch(/Shell syntax/);
    expect(fake.state.calls.length).toBe(before);
  });

  it("a configured environment's --profile is used; an unknown one is refused before anything runs", async () => {
    const r = await reg.call('aws_cli', { env: 'prod', args: ['logs', 'describe-log-groups', '--profile', 'fake-sso'] }, ctx);
    expect(r.output).toMatch(/^needs_login: .*aws sso login --profile fake-sso/);
    const before = fake.state.calls.length;
    const bad = await reg.call('aws_cli', { env: 'prod', args: ['logs', 'describe-log-groups', '--profile', 'default'] }, ctx);
    expect(bad.output).toMatch(/--profile default isn't one of the configured AWS environments/);
    expect(fake.state.calls.length).toBe(before);
  });
});

describe('aws_cli: the SDK tools stay the fallback', () => {
  it('without the aws binary, aws_cli supersedes nothing (the cw_* tools stay); with it, it replaces them', async () => {
    const envs: AwsEnv[] = [{ label: 'prod', profile: 'p', region: 'us-east-1' }];
    const absent = new AwsCliSource({ envs: () => envs, shellPath: async () => '/nowhere', bin: null, onLogin: () => {} });
    await absent.locate();
    expect(absent.supersedes()).toEqual([]);
    expect(absent.health().health).toBe('not_configured');
    const present = new AwsCliSource({ envs: () => envs, shellPath: async () => '', bin: '/bin/echo', onLogin: () => {} });
    await present.locate();
    expect(present.supersedes()).toEqual(['cw_']);
  });
});
