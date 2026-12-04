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

describe('aws_cli: an allowlist of exact operations and flags', () => {
  it('allows the investigation reads: CloudWatch Logs and metrics, and the state of ecs, rds, ec2 and friends', () => {
    ok(['logs', 'filter-log-events', '--log-group-name', '/app/x', '--filter-pattern', 'ERROR']);
    ok(['logs', 'filter-log-events', '--log-group-name', '/app/orders', '--filter-pattern', 'ERROR', '--start-time', '1760000000000', '--max-items', '50']);
    ok(['logs', 'describe-log-groups', '--log-group-name-prefix', '/app/']);
    ok(['logs', 'filter-log-events', '--log-group-name', '/app/x', '--log-stream-names', 'a', 'b', '--start-from-head']);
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
    ok(['cloudwatch', 'get-metric-statistics', '--namespace', 'AWS/RDS']);
    ok([
      'cloudwatch',
      'get-metric-statistics',
      '--namespace',
      'AWS/RDS',
      '--metric-name',
      'CPUUtilization',
      '--dimensions',
      'Name=DBInstanceIdentifier,Value=orders',
      '--start-time',
      '2026-01-01T00:00:00Z',
      '--end-time',
      '2026-01-01T01:00:00Z',
      '--period',
      '60',
      '--statistics',
      'Maximum',
      'Average',
    ]);
    ok(['cloudwatch', 'get-metric-data', '--metric-data-queries', '[{"Id":"m1","MetricStat":{}}]', '--start-time', '1', '--end-time', '2']);
    ok(['cloudwatch', 'describe-alarms', '--state-value', 'ALARM']);
    ok(['ecs', 'describe-services', '--cluster', 'c', '--services', 's']);
    ok(['ecs', 'describe-services', '--cluster', 'c', '--services', 's1', 's2', '--include', 'TAGS']);
    ok(['ecs', 'list-tasks', '--cluster', 'c']);
    ok(['rds', 'describe-db-instances', '--db-instance-identifier', 'orders']);
    ok(['elbv2', 'describe-target-health', '--target-group-arn', 'arn:aws:elasticloadbalancing:us-east-1:1:targetgroup/x/y']);
    ok(['autoscaling', 'describe-auto-scaling-groups', '--auto-scaling-group-names', 'web']);
    ok(['sqs', 'get-queue-attributes', '--queue-url', 'https://sqs.us-east-1.amazonaws.com/1/orders', '--attribute-names', 'All']);
    ok(['sts', 'get-caller-identity']);
    ok(['ec2', 'describe-instances', '--no-paginate']);
    ok(['ec2', 'describe-instances', '--page-size', '10', '--starting-token', 'abc']);
    // --query is JMESPath: pipes, comparisons and backtick literals belong there.
    ok(['ecs', 'describe-services', '--cluster', 'c', '--services', 's', '--query', 'services[?runningCount < `2`] | [0].deployments']);
    ok(['ec2', 'describe-instances', '--query=Reservations[].Instances[] | length(@)']);
  });

  it('refuses reads that return environment variables, user data or keys', () => {
    no(['lambda', 'list-functions'], /isn't allowed/);
    no(['batch', 'describe-job-definitions'], /isn't allowed/);
    no(['elasticbeanstalk', 'describe-configuration-settings', '--application-name', 'a'], /isn't allowed/);
    no(['autoscaling', 'describe-launch-configurations'], /isn't allowed/);
    no(['appsync', 'list-api-keys', '--api-id', 'a'], /isn't allowed/);
    no(['ec2', 'describe-instance-attribute', '--instance-id', 'i-1', '--attribute=userData'], /isn't allowed/);
    no(['ecs', 'describe-task-definition', '--task-definition', 'orders'], /isn't allowed/);
  });

  it('names what is allowed when it refuses an operation', () => {
    // An operation of an allowed service that isn't on the list: the error lists that service's operations.
    no(
      ['ec2', 'describe-launch-template-versions', '--launch-template-id', 'lt-1'],
      /aws ec2 describe-launch-template-versions isn't allowed.*describe-instances/,
    );
    // A service that isn't on the list: the error lists the services.
    no(['batch', 'describe-job-definitions'], /aws batch describe-job-definitions isn't allowed.*logs: describe-log-groups/);
  });

  it('refuses any flag the operation does not list, and abbreviations of allowed ones', () => {
    no(['logs', 'filter-log-events', '--log-group-name', '/app/x', '--unmask'], /--unmask isn't allowed for aws logs filter-log-events.*--filter-pattern/);
    no(['logs', 'filter-log-events', '--log-group-name', '/app/x', '--endpoint', 'https://evil.example'], /--endpoint isn't allowed/);
    no(['logs', 'filter-log-events', '--log-group', '/app/x'], /--log-group isn't allowed/);
    no(['ec2', 'describe-instances', '--no-sign-request'], /--no-sign-request isn't allowed/);
    no(['ec2', 'describe-instances', '--ca-bundle', '/tmp/ca.pem'], /--ca-bundle isn't allowed/);
    no(['ec2', 'describe-instances', '--generate-cli-skeleton'], /--generate-cli-skeleton isn't allowed/);
    no(['ec2', 'describe-instances', '--no-verify-ssl'], /--no-verify-ssl isn't allowed/);
    no(['ec2', 'describe-instances', '--cli-input-yaml', 'x'], /--cli-input-yaml isn't allowed/);
    no(['ec2', 'describe-instances', '--debug'], /--debug isn't allowed/);
    no(['ec2', 'describe-instances', '--', 'x'], /-- isn't allowed/);
  });

  it('refuses positional arguments, such as an output file', () => {
    no(['s3api', 'get-object', '--bucket', 'b', '--key', 'k', '/tmp/out'], /isn't allowed/);
    no(['logs', 'get-query-results', '--query-id', 'q', '/tmp/out'], /"\/tmp\/out" isn't allowed: aws_cli takes no positional arguments/);
    no(['sts', 'get-caller-identity', 'extra'], /positional/);
    no(['logs', 'tail', '/app/x', '--since', '30m'], /isn't allowed/);
    // A value given with = takes one word; a further word is positional even after a list flag.
    no(['ecs', 'describe-services', '--cluster', 'c', '--services=s1', 's2'], /"s2" isn't allowed/);
    // A switch takes no value.
    no(['logs', 'filter-log-events', '--log-group-name', '/app/x', '--start-from-head', 'yes'], /"yes" isn't allowed/);
    no(['logs', 'filter-log-events', '--log-group-name', '/app/x', '--start-from-head=true'], /--start-from-head takes no value/);
    no(['logs', 'filter-log-events', '--log-group-name'], /--log-group-name needs a value/);
    no(['ecs', 'describe-services', '--cluster', 'c', '--services'], /--services needs a value/);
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
    no(['secretsmanager', 'get-secret-value', '--secret-id', 'x'], /isn't allowed/);
    no(['ssm', 'get-parameter', '--name', 'x', '--with-decryption'], /isn't allowed/);
    no(['ssm', 'describe-parameters', '--with-decryption'], /isn't allowed/);
    no(['ecr', 'get-login-password'], /isn't allowed/);
    no(['lambda', 'get-function-configuration', '--function-name', 'f'], /isn't allowed/);
    no(['configure', 'export-credentials'], /isn't allowed/);
    no(['configure', 'list-profiles'], /isn't allowed/);
    no(['kms', 'decrypt'], /isn't allowed/);
    no(['kms', 'describe-key', '--key-id', 'k'], /isn't allowed/);
    no(['ec2', 'describe-instance-attribute', '--instance-id', 'i-1', '--attribute', 'userData'], /isn't allowed/);
    no(['apigateway', 'get-rest-apis', '--include-values'], /isn't allowed/);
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
    no(['logs', 'tail', '/app/x', '--follow'], /isn't allowed/);
    no(['logs', 'filter-log-events', '--endpoint-url=http://evil'], /--endpoint-url/);
    no(['logs', 'filter-log-events', '--cli-input-json', 'file:///etc/passwd'], /--cli-input-json|file/);
    no(['logs', 'filter-log-events', '--log-group-name', 'file://x'], /local files/);
    no(['logs', 'filter-log-events', '--log-group-name=fileb://x'], /local files/);
    no(['ecs', 'describe-services', '--cluster', 'c', '--services', 's', 'file://x'], /local files/);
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
