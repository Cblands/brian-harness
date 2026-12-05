import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import type { CloudWatchLogsClient } from '@aws-sdk/client-cloudwatch-logs';
import type { CloudWatchClient } from '@aws-sdk/client-cloudwatch';
import type { AwsEnv, OnCallStatus } from '@shared/oncall';
import type { ToolDef } from '../../tools/registry';
import { NeedsLoginError, truncateResult, type LogSource, type SourceHealthInfo } from './types';

const home = () => process.env.HOME || homedir();

/** Profile names in ~/.aws/config (`[profile x]`, `[default]`) and ~/.aws/credentials (`[x]`). Nothing is hardcoded. */
export function listAwsProfiles(env: NodeJS.ProcessEnv = process.env): string[] {
  const read = (p: string) => {
    try {
      return readFileSync(p, 'utf8');
    } catch {
      return '';
    }
  };
  const names = new Set<string>();
  for (const line of read(env.AWS_CONFIG_FILE || join(home(), '.aws', 'config')).split('\n')) {
    const m = /^\s*\[\s*(?:profile\s+)?([^\]\s]+)\s*\]/.exec(line);
    // [sso-session x] and [services x] are not profiles; a bare [x] other than default is ignored by the SDK too.
    if (m && !/^\s*\[\s*(sso-session|services)\s/.test(line) && (/^\s*\[\s*profile\s/.test(line) || m[1] === 'default')) names.add(m[1]!);
  }
  for (const line of read(env.AWS_SHARED_CREDENTIALS_FILE || join(home(), '.aws', 'credentials')).split('\n')) {
    const m = /^\s*\[\s*([^\]\s]+)\s*\]/.exec(line);
    if (m) names.add(m[1]!);
  }
  return [...names].sort();
}

/** Each profile with the `region` its ~/.aws/config section sets (null when it sets none). */
export function listAwsProfileDetails(env: NodeJS.ProcessEnv = process.env): { name: string; region: string | null }[] {
  let config = '';
  try {
    config = readFileSync(env.AWS_CONFIG_FILE || join(home(), '.aws', 'config'), 'utf8');
  } catch {
    /* no config file */
  }
  const regions = new Map<string, string>();
  let section: string | null = null;
  for (const line of config.split('\n')) {
    const head = /^\s*\[\s*(?:profile\s+)?([^\]\s]+)\s*\]/.exec(line);
    if (head) {
      section = /^\s*\[\s*(sso-session|services)\s/.test(line) ? null : head[1]!;
      continue;
    }
    const region = /^\s*region\s*=\s*(\S+)/.exec(line);
    if (section && region) regions.set(section, region[1]!);
  }
  return listAwsProfiles(env).map((name) => ({ name, region: regions.get(name) ?? null }));
}

/** Expired or missing SSO tokens (the SDK's messages all say to run `aws sso login`). */
export function isSsoExpired(e: unknown): boolean {
  const msg = e instanceof Error ? `${e.name} ${e.message}` : String(e);
  return /aws sso login|SSO session|SSO Token|Token is expired|ExpiredToken|UnauthorizedException/i.test(msg);
}

const minutesAgo = (m: number, now: number) => now - m * 60_000;
const ts = (ms: number | undefined) => (ms ? new Date(ms).toISOString() : '?');

interface Clients {
  logs: CloudWatchLogsClient;
  metrics: CloudWatchClient;
}

/** The AWS SDK is loaded by the first call to AWS, not when the app starts (docs/architecture.md, "Startup"). */
async function loadSdk() {
  const [logs, metrics, credentials] = await Promise.all([
    import('@aws-sdk/client-cloudwatch-logs'),
    import('@aws-sdk/client-cloudwatch'),
    import('@aws-sdk/credential-providers'),
  ]);
  return { logs, metrics, credentials };
}
type Sdk = Awaited<ReturnType<typeof loadSdk>>;

export interface CloudWatchDeps {
  envs(): AwsEnv[];
  /** An env's credentials need a login (SSO expired), or work again. */
  onLogin(env: AwsEnv, needsLogin: boolean): void;
  now?(): number;
  /** Insights polling interval (tests shorten it). */
  pollMs?: number;
}

/**
 * CloudWatch Logs and Metrics as a log source. One client pair per
 * configured environment ({label, profile, region}); credentials come from the profile in
 * ~/.aws (SSO sessions included) through `fromIni`. An expired SSO session makes the tool
 * return a needs_login error and raises one Inbox item with "Run in Terminal".
 */
export class CloudWatchSource implements LogSource {
  readonly id = 'cloudwatch';
  private readonly clients = new Map<string, Clients>();
  private readonly state = new Map<string, SourceHealthInfo>();

  constructor(private readonly deps: CloudWatchDeps) {}

  describe(): string {
    const envs = this.deps.envs();
    return envs.length
      ? `CloudWatch Logs and Metrics in ${envs.map((e) => `${e.label} (${e.region})`).join(', ')}: cw_list_log_groups, cw_filter_logs, cw_insights_query, cw_metric.`
      : 'CloudWatch: no AWS environments configured.';
  }

  health(): SourceHealthInfo {
    const envs = this.deps.envs();
    if (!envs.length) return { health: 'not_configured', detail: 'No AWS environments' };
    const bad = envs.map((e) => [e, this.state.get(e.label)] as const).filter(([, s]) => s && s.health !== 'ok');
    if (!bad.length) return { health: 'ok', detail: null };
    return {
      health: bad.some(([, s]) => s!.health === 'needs_login') ? 'needs_login' : 'error',
      detail: bad.map(([e, s]) => `${e.label}: ${s!.detail}`).join('; '),
    };
  }

  envHealth(): OnCallStatus['aws'] {
    return this.deps
      .envs()
      .map((e) => ({ label: e.label, profile: e.profile, ...(this.state.get(e.label) ?? { health: 'ok' as const, detail: 'not checked yet' }) }));
  }

  /** Another reader of the same profile (the AWS CLI) saw the session expire, or work again. */
  setEnvHealth(label: string, needsLogin: boolean): void {
    this.state.set(label, needsLogin ? { health: 'needs_login', detail: 'SSO session expired' } : { health: 'ok', detail: null });
  }

  /** A cheap call per environment (Settings › On-call "Check"). */
  async check(): Promise<OnCallStatus['aws']> {
    await Promise.all(
      this.deps.envs().map((e) => this.call(e.label, (c, _e, aws) => c.logs.send(new aws.logs.DescribeLogGroupsCommand({ limit: 1 }))).catch(() => {})),
    );
    return this.envHealth();
  }

  /** Drops cached clients (settings or ~/.aws changed). */
  reset(): void {
    for (const c of this.clients.values()) {
      c.logs.destroy();
      c.metrics.destroy();
    }
    this.clients.clear();
  }

  private env(label: string): AwsEnv {
    const envs = this.deps.envs();
    const e = envs.find((x) => x.label.toLowerCase() === label.toLowerCase());
    if (!e) throw new Error(`Unknown AWS environment "${label}". Configured: ${envs.map((x) => x.label).join(', ') || 'none (Settings › On-call › AWS)'}`);
    return e;
  }

  private clientsFor(e: AwsEnv, aws: Sdk): Clients {
    const key = `${e.label}|${e.profile}|${e.region}`;
    let c = this.clients.get(key);
    if (!c) {
      // fromIni resolves SSO profiles (sso_session or legacy) itself; ignoreCache re-reads ~/.aws after edits.
      const credentials = aws.credentials.fromIni({ profile: e.profile, ignoreCache: true });
      c = {
        logs: new aws.logs.CloudWatchLogsClient({ region: e.region, credentials, maxAttempts: 2 }),
        metrics: new aws.metrics.CloudWatchClient({ region: e.region, credentials, maxAttempts: 2 }),
      };
      this.clients.set(key, c);
    }
    return c;
  }

  private async call<T>(label: string, fn: (c: Clients, e: AwsEnv, aws: Sdk) => Promise<T>): Promise<T> {
    const e = this.env(label);
    try {
      const aws = await loadSdk();
      const out = await fn(this.clientsFor(e, aws), e, aws);
      if (this.state.get(e.label)?.health !== 'ok') {
        this.state.set(e.label, { health: 'ok', detail: null });
        this.deps.onLogin(e, false);
      }
      return out;
    } catch (err) {
      if (isSsoExpired(err)) {
        // Credentials are cached per client; a fresh one picks up the new token after login.
        this.clients.delete(`${e.label}|${e.profile}|${e.region}`);
        this.state.set(e.label, { health: 'needs_login', detail: `SSO session expired for profile ${e.profile}` });
        this.deps.onLogin(e, true);
        throw new NeedsLoginError(
          `needs_login: the AWS SSO session for "${e.label}" (profile ${e.profile}) has expired. The user must run: aws sso login --profile ${e.profile}`,
          {
            command: `aws sso login --profile ${e.profile}`,
            profile: e.profile,
          },
        );
      }
      const msg = err instanceof Error ? `${err.name !== 'Error' ? `${err.name}: ` : ''}${err.message}` : String(err);
      if (/CredentialsProviderError|Could not load credentials|not found/i.test(msg)) this.state.set(e.label, { health: 'error', detail: msg.slice(0, 200) });
      throw new Error(`CloudWatch (${e.label}): ${msg}`, { cause: err });
    }
  }

  tools(): ToolDef<never>[] {
    const now = () => this.deps.now?.() ?? Date.now();
    const env = z.string().min(1).max(40).describe('AWS environment label from the profile/runbook, e.g. "prod"');
    const window = {
      startMin: z.number().int().min(1).max(20_160).describe('Start of the window, in minutes ago (e.g. 60)'),
      endMin: z.number().int().min(0).max(20_160).optional().describe('End of the window, in minutes ago (default 0 = now)'),
    };
    const t = <S extends z.ZodType>(d: Omit<ToolDef<z.output<S>>, 'source' | 'readOnly' | 'inputSchema'> & { inputSchema: S }) =>
      ({ ...d, readOnly: true, source: 'oncall' }) as unknown as ToolDef<never>;
    return [
      t({
        name: 'cw_list_log_groups',
        description: 'List CloudWatch log groups in an AWS environment, optionally by name prefix (max 50).',
        inputSchema: z.object({ env, prefix: z.string().max(512).optional() }),
        run: (i) =>
          this.call(i.env, async (c, _e, aws) => {
            const r = await c.logs.send(new aws.logs.DescribeLogGroupsCommand({ logGroupNamePrefix: i.prefix || undefined, limit: 50 }));
            const groups = r.logGroups ?? [];
            if (!groups.length) return `No log groups${i.prefix ? ` start with "${i.prefix}"` : ''} in ${i.env}.`;
            return truncateResult(
              groups.map((g) => `- ${g.logGroupName}${g.retentionInDays ? ` (retention ${g.retentionInDays} d)` : ''}`).join('\n') +
                (r.nextToken ? '\n… more groups exist; use a longer prefix' : ''),
            );
          }),
      }),
      t({
        name: 'cw_filter_logs',
        description:
          'Search one CloudWatch log group with a filter pattern (CloudWatch syntax, e.g. "ERROR" or "{ $.level = \\"error\\" }") in a time window. Returns matching events, newest last.',
        inputSchema: z.object({
          env,
          logGroup: z.string().min(1).max(512),
          pattern: z.string().max(1024).optional().describe('Filter pattern; empty = every event'),
          ...window,
          limit: z.number().int().min(1).max(1000).optional().describe('Max events (default 100)'),
        }),
        run: (i) =>
          this.call(i.env, async (c, _e, aws) => {
            const limit = i.limit ?? 100;
            const events: { timestamp?: number; message?: string; logStreamName?: string }[] = [];
            let nextToken: string | undefined;
            for (let page = 0; page < 10 && events.length < limit; page++) {
              const r = await c.logs.send(
                new aws.logs.FilterLogEventsCommand({
                  logGroupName: i.logGroup,
                  filterPattern: i.pattern || undefined,
                  startTime: minutesAgo(i.startMin, now()),
                  endTime: minutesAgo(i.endMin ?? 0, now()),
                  limit: limit - events.length,
                  nextToken,
                }),
              );
              events.push(...(r.events ?? []));
              nextToken = r.nextToken;
              if (!nextToken) break;
            }
            const head = `${events.length} event(s) in ${i.logGroup} (${i.env}) from ${i.startMin} to ${i.endMin ?? 0} min ago${i.pattern ? ` matching ${JSON.stringify(i.pattern)}` : ''}${nextToken ? ' (more exist)' : ''}:`;
            return truncateResult([head, ...events.map((e) => `${ts(e.timestamp)} [${e.logStreamName ?? '?'}] ${(e.message ?? '').trimEnd()}`)].join('\n'));
          }),
      }),
      t({
        name: 'cw_insights_query',
        description:
          'Run a CloudWatch Logs Insights query over one or more log groups in a time window and wait for the result (up to 60 s). Example: "fields @timestamp, @message | filter @message like /ERROR/ | sort @timestamp desc | limit 50".',
        inputSchema: z.object({ env, logGroups: z.array(z.string().min(1).max(512)).min(1).max(20), query: z.string().min(1).max(10_000), ...window }),
        timeoutMs: 75_000,
        run: (i, ctx) =>
          this.call(i.env, async (c, _e, aws) => {
            const start = await c.logs.send(
              new aws.logs.StartQueryCommand({
                logGroupNames: i.logGroups,
                queryString: i.query,
                startTime: Math.floor(minutesAgo(i.startMin, now()) / 1000),
                endTime: Math.ceil(minutesAgo(i.endMin ?? 0, now()) / 1000),
              }),
            );
            const queryId = start.queryId!;
            const until = Date.now() + 60_000;
            for (;;) {
              if (ctx.signal?.aborted) throw new Error('Aborted');
              const r = await c.logs.send(new aws.logs.GetQueryResultsCommand({ queryId }));
              if (r.status === 'Complete') {
                const rows = (r.results ?? []).map((row) =>
                  Object.fromEntries(row.filter((f) => f.field !== '@ptr').map((f) => [f.field ?? '?', f.value ?? ''])),
                );
                const stats = r.statistics ? ` · ${r.statistics.recordsMatched ?? '?'} matched of ${r.statistics.recordsScanned ?? '?'} scanned` : '';
                return truncateResult(
                  [`${rows.length} row(s) from ${i.logGroups.join(', ')} (${i.env})${stats}:`, ...rows.map((row) => JSON.stringify(row))].join('\n'),
                );
              }
              if (r.status === 'Failed' || r.status === 'Cancelled' || r.status === 'Timeout' || r.status === 'Unknown')
                throw new Error(`Insights query ${r.status?.toLowerCase()}`);
              if (Date.now() > until) {
                await c.logs.send(new aws.logs.StopQueryCommand({ queryId })).catch(() => {});
                throw new Error('Insights query still running after 60 s; narrow the window or the log groups');
              }
              await new Promise((res) => setTimeout(res, this.deps.pollMs ?? 1000));
            }
          }),
      }),
      t({
        name: 'cw_metric',
        description:
          'Read one CloudWatch metric (e.g. namespace "AWS/RDS", metric "CPUUtilization", dimensions {"DBInstanceIdentifier": "orders"}) as datapoints over a window.',
        inputSchema: z.object({
          env,
          namespace: z.string().min(1).max(255),
          metric: z.string().min(1).max(255),
          dimensions: z.record(z.string().max(255), z.string().max(1024)).optional(),
          stat: z.string().min(1).max(50).optional().describe('Average (default), Sum, Maximum, Minimum, SampleCount, p99…'),
          period: z.number().int().min(1).max(86_400).optional().describe('Seconds per datapoint (default 60)'),
          ...window,
        }),
        run: (i) =>
          this.call(i.env, async (c, _e, aws) => {
            const r = await c.metrics.send(
              new aws.metrics.GetMetricDataCommand({
                StartTime: new Date(minutesAgo(i.startMin, now())),
                EndTime: new Date(minutesAgo(i.endMin ?? 0, now())),
                ScanBy: 'TimestampAscending',
                MetricDataQueries: [
                  {
                    Id: 'm1',
                    MetricStat: {
                      Metric: {
                        Namespace: i.namespace,
                        MetricName: i.metric,
                        Dimensions: Object.entries(i.dimensions ?? {}).map(([Name, Value]) => ({ Name, Value })),
                      },
                      Period: i.period ?? 60,
                      Stat: i.stat ?? 'Average',
                    },
                  },
                ],
              }),
            );
            const res = r.MetricDataResults?.[0];
            const points = (res?.Timestamps ?? []).map((t, k) => `${t.toISOString()} ${res!.Values?.[k] ?? '?'}`);
            const dims = Object.entries(i.dimensions ?? {})
              .map(([k, v]) => `${k}=${v}`)
              .join(', ');
            return truncateResult(
              [
                `${i.namespace} ${i.metric}${dims ? ` (${dims})` : ''} ${i.stat ?? 'Average'} per ${i.period ?? 60} s in ${i.env}, ${points.length} point(s)${res?.StatusCode && res.StatusCode !== 'Complete' ? ` · ${res.StatusCode}` : ''}:`,
                ...points,
              ].join('\n'),
            );
          }),
      }),
    ];
  }
}
