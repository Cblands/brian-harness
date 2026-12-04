import { execFile } from 'node:child_process';
import { z } from 'zod';
import type { AwsEnv } from '@shared/oncall';
import type { ToolDef } from '../../tools/registry';
import { cliBaseEnv, which } from '../../platform/shellEnv';
import { NeedsLoginError, truncateResult, type LogSource, type SourceHealthInfo } from './types';

const TIMEOUT_MS = 60_000;

/**
 * The allowlist: the only operations aws_cli runs, each with the only flags it takes. `--name`
 * takes one value, `--name...` one or more values (a list), `--name!` no value (a switch).
 *
 * Add an operation only if its output can never hold secrets, credentials, environment variables,
 * user data or file contents, and it changes nothing (in AWS or on this Mac). Many reads that look
 * harmless are not: `lambda list-functions` returns environment variables, for example. When in
 * doubt, leave it out. Add only flags that select or limit what is read.
 */
const OPERATIONS: Record<string, Record<string, string>> = {
  logs: {
    'describe-log-groups':
      '--log-group-name-prefix --log-group-name-pattern --log-group-identifiers... --log-group-class --account-identifiers... --include-linked-accounts! --limit',
    'describe-log-streams': '--log-group-name --log-group-identifier --log-stream-name-prefix --order-by --descending! --limit',
    'describe-metric-filters': '--log-group-name --filter-name-prefix --metric-name --metric-namespace --limit',
    // Not --unmask: it would show data that a data protection policy masks.
    'filter-log-events':
      '--log-group-name --log-group-identifier --log-stream-names... --log-stream-name-prefix --start-time --end-time --filter-pattern --start-from-head! --limit',
    'get-log-events': '--log-group-name --log-group-identifier --log-stream-name --start-time --end-time --start-from-head! --limit',
    'start-query': '--log-group-name --log-group-names... --log-group-identifiers... --start-time --end-time --query-string --query-language --limit',
    'get-query-results': '--query-id',
    'stop-query': '--query-id',
  },
  cloudwatch: {
    'get-metric-statistics': '--namespace --metric-name --dimensions... --start-time --end-time --period --statistics... --extended-statistics... --unit',
    'get-metric-data': '--metric-data-queries... --start-time --end-time --scan-by --max-datapoints --label-options',
    'list-metrics': '--namespace --metric-name --dimensions... --recently-active --include-linked-accounts! --owning-account',
    'describe-alarms':
      '--alarm-names... --alarm-name-prefix --alarm-types... --children-of-alarm-name --parents-of-alarm-name --state-value --action-prefix --max-records',
    'describe-alarm-history': '--alarm-name --alarm-types... --history-item-type --start-date --end-date --scan-by --max-records',
    'describe-alarms-for-metric': '--metric-name --namespace --statistic --extended-statistic --dimensions... --period --unit',
  },
  // Not describe-tasks (container overrides can carry environment variables) or describe-task-definition.
  ecs: {
    'list-clusters': '--max-results',
    'describe-clusters': '--clusters... --include...',
    'list-services': '--cluster --launch-type --scheduling-strategy --max-results',
    'describe-services': '--cluster --services... --include...',
    'list-tasks': '--cluster --container-instance --family --started-by --service-name --desired-status --launch-type --max-results',
    'describe-container-instances': '--cluster --container-instances... --include...',
  },
  // Not describe-cluster: a connected cluster's activation code is in it.
  eks: {
    'list-clusters': '--include... --max-results',
    'list-nodegroups': '--cluster-name --max-results',
    'describe-nodegroup': '--cluster-name --nodegroup-name',
    'list-updates': '--name --nodegroup-name --addon-name --max-results',
    'describe-update': '--name --update-id --nodegroup-name --addon-name',
  },
  // Not describe-instance-attribute or the launch template reads: they return user data.
  ec2: {
    'describe-instances': '--instance-ids... --filters... --max-results',
    'describe-instance-status': '--instance-ids... --filters... --include-all-instances! --max-results',
    'describe-security-groups': '--group-ids... --group-names... --filters... --max-results',
    'describe-subnets': '--subnet-ids... --filters... --max-results',
  },
  rds: {
    'describe-db-instances': '--db-instance-identifier --filters... --max-records',
    'describe-db-clusters': '--db-cluster-identifier --filters... --include-shared! --max-records',
    'describe-events': '--source-identifier --source-type --start-time --end-time --duration --event-categories... --filters... --max-records',
  },
  elbv2: {
    'describe-load-balancers': '--load-balancer-arns... --names...',
    'describe-target-groups': '--load-balancer-arn --target-group-arns... --names...',
    'describe-target-health': '--target-group-arn --targets... --include...',
  },
  // Not describe-launch-configurations: it returns user data.
  autoscaling: {
    'describe-auto-scaling-groups': '--auto-scaling-group-names... --filters... --max-records',
    'describe-auto-scaling-instances': '--instance-ids... --max-records',
    'describe-scaling-activities': '--activity-ids... --auto-scaling-group-name --include-deleted-groups! --max-records',
  },
  // Not list-functions, get-function or get-function-configuration: they return environment variables.
  lambda: {
    'get-function-concurrency': '--function-name',
    'list-event-source-mappings': '--function-name --event-source-arn',
  },
  sqs: {
    'list-queues': '--queue-name-prefix --max-results',
    'get-queue-url': '--queue-name --queue-owner-aws-account-id',
    'get-queue-attributes': '--queue-url --attribute-names...',
  },
  dynamodb: {
    'list-tables': '--exclusive-start-table-name --limit',
    'describe-table': '--table-name',
  },
  sts: {
    'get-caller-identity': '',
  },
};

/**
 * Flags every operation takes. --profile and --region must name a configured environment; --output
 * is dropped because Brian always asks for json. The rest only shape or page the output.
 */
const GLOBAL_FLAGS = '--profile --region --output --query --no-paginate! --max-items --page-size --starting-token';

type Arity = 'one' | 'many' | 'none';

function parseFlags(spec: string): Map<string, Arity> {
  return new Map(
    spec
      .split(/\s+/)
      .filter(Boolean)
      .map((f): [string, Arity] => (f.endsWith('...') ? [f.slice(0, -3), 'many'] : f.endsWith('!') ? [f.slice(0, -1), 'none'] : [f, 'one'])),
  );
}

const GLOBALS = parseFlags(GLOBAL_FLAGS);
const ALLOWED = new Map(
  Object.entries(OPERATIONS).map(([service, ops]) => [service, new Map(Object.entries(ops).map(([op, spec]) => [op, parseFlags(spec)]))]),
);

/** The allowed operations, one line per service, for the tool description and errors. */
function operationList(): string {
  return [...ALLOWED].map(([service, ops]) => `${service}: ${[...ops.keys()].join(', ')}`).join('; ');
}

/** Shell metacharacters. aws_cli never uses a shell; they're refused so a "piped" command can't even look like one. */
const METACHARS = /[|;&`$<>\r\n]/;
/** Flags whose values are expressions with their own syntax (JMESPath, Logs Insights, filter patterns): `|`, `>` and backticks are normal there. */
const EXPRESSION_FLAGS = new Set(['--query', '--query-string', '--filter-pattern']);

export interface CheckedArgs {
  /** The command without --profile, --region and --output (Brian adds those). */
  args: string[];
  /** A --profile / --region the command named (already checked against the configured environments). */
  profile: string | null;
  region: string | null;
}

/**
 * Throws a readable reason unless `args` is an allowed read-only AWS CLI command. `envs` are the
 * configured environments: a --profile or --region must be one of theirs.
 */
export function checkAwsArgs(args: string[], envs: Pick<AwsEnv, 'profile' | 'region'>[] = []): CheckedArgs {
  const [service, op] = args;
  if (!service || !op || service.startsWith('-') || op.startsWith('-'))
    throw new Error('Give the service and the operation first, e.g. ["logs", "filter-log-events", "--log-group-name", "/app/x"]');
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    const flag = a.startsWith('--') ? a.split('=')[0]! : null;
    const value = flag && a.includes('=') ? a.slice(a.indexOf('=') + 1) : flag ? null : a;
    const owner = flag ? flag : (args[i - 1] ?? '').startsWith('--') ? args[i - 1]!.split('=')[0]! : null;
    if (value !== null && owner && EXPRESSION_FLAGS.has(owner)) continue;
    if (METACHARS.test(a)) throw new Error(`Shell syntax isn't allowed ("${a.slice(0, 40)}"): aws_cli runs one command, without a shell, pipes or redirects`);
  }
  const ops = ALLOWED.get(service);
  if (!ops)
    throw new Error(
      `aws ${service} ${op} isn't allowed: aws_cli runs only a fixed list of read operations, which can't reveal secrets. They are: ${operationList()}`,
    );
  const flags = ops.get(op);
  if (!flags) throw new Error(`aws ${service} ${op} isn't allowed: the ${service} operations aws_cli runs are ${[...ops.keys()].join(', ')}`);
  if (args.some((a) => /(^|=)(file|fileb):\/\//i.test(a))) throw new Error('Arguments may not read local files (file://)');
  return checkFlags(args, flags, envs);
}

function checkFlags(args: string[], flags: Map<string, Arity>, envs: Pick<AwsEnv, 'profile' | 'region'>[]): CheckedArgs {
  const command = `aws ${args[0]} ${args[1]}`;
  const own = [...flags.keys()];
  const usage = `${command} takes ${own.length ? own.join(', ') : 'no flags of its own'}, and any command takes ${[...GLOBALS.keys()].join(', ')}`;
  const out: string[] = args.slice(0, 2);
  let profile: string | null = null;
  let region: string | null = null;
  for (let i = 2; i < args.length; i++) {
    const a = args[i]!;
    // A word that doesn't belong to a flag is positional, and some operations write a positional to a local file.
    if (!a.startsWith('--'))
      throw new Error(`"${a.slice(0, 40)}" isn't allowed: aws_cli takes no positional arguments; every value follows its flag. ${usage}`);
    // Exact names only: the AWS CLI also accepts abbreviations (--endpoint for --endpoint-url), which therefore aren't listed.
    const eq = a.indexOf('=');
    const name = eq === -1 ? a : a.slice(0, eq);
    const arity = flags.get(name) ?? GLOBALS.get(name);
    if (!arity) throw new Error(`${name} isn't allowed for ${command}. ${usage}`);
    const words = [a];
    let value: string | undefined;
    if (eq !== -1) {
      if (arity === 'none') throw new Error(`${name} takes no value`);
      value = a.slice(eq + 1);
    } else if (arity !== 'none') {
      // A list flag takes every word up to the next flag, as the AWS CLI does.
      while (i + 1 < args.length && !args[i + 1]!.startsWith('--') && (arity === 'many' || words.length === 1)) words.push(args[++i]!);
      if (words.length === 1) throw new Error(`${name} needs a value`);
      value = words[1];
    }
    if (name === '--profile') {
      if (!envs.some((e) => e.profile === value))
        throw new Error(`--profile ${value} isn't one of the configured AWS environments (${[...new Set(envs.map((e) => e.profile))].join(', ') || 'none'})`);
      profile = value!;
    } else if (name === '--region') {
      if (!envs.some((e) => e.region === value))
        throw new Error(`--region ${value} isn't one of the configured AWS environments (${[...new Set(envs.map((e) => e.region))].join(', ') || 'none'})`);
      region = value!;
    } else if (name !== '--output') out.push(...words); // --output: always json (Brian sets it).
  }
  return { args: out, profile, region };
}

/** The AWS CLI's messages for an expired or missing SSO token. */
export function isCliSsoError(stderr: string): boolean {
  return /aws sso login|Token has expired|Error loading SSO Token|SSO session|UnauthorizedSSOToken|The SSO session associated with this profile/i.test(stderr);
}

export interface AwsCliDeps {
  envs(): AwsEnv[];
  shellPath(): Promise<string>;
  /** An explicit binary (tests); otherwise `aws` on the login shell's PATH. */
  bin?: string | null;
  /** Report an environment's credentials as needing `aws sso login`, or fine again. */
  onLogin(env: AwsEnv, needsLogin: boolean): void;
}

/**
 * The AWS CLI as the primary investigation source (it's what an engineer on
 * call would use, with the same `aws sso login` session). One tool, `aws_cli`, runs one allowlisted
 * read command in a configured environment: no shell, Brian sets --profile, --region, --output json
 * and no pager; any operation or flag not on the allowlist is refused.
 */
export class AwsCliSource implements LogSource {
  readonly id = 'awscli';
  private binPath: string | null | undefined;
  private version: string | null = null;

  constructor(private readonly deps: AwsCliDeps) {}

  /** Finds `aws` once (null = not installed). */
  async locate(): Promise<string | null> {
    if (this.binPath !== undefined) return this.binPath;
    this.binPath = this.deps.bin ?? (await which('aws', await this.deps.shellPath()));
    if (this.binPath) {
      this.version = await new Promise<string | null>((res) =>
        execFile(this.binPath!, ['--version'], { timeout: 10_000 }, (err, stdout, stderr) =>
          res(err ? null : (`${stdout}${stderr}`.trim().split(/\s+/)[0] ?? null)),
        ),
      );
    }
    return this.binPath;
  }

  info(): { found: boolean; version: string | null } {
    return { found: !!this.binPath, version: this.version };
  }

  describe(): string {
    const envs = this.deps.envs();
    if (!this.binPath) return 'AWS CLI: not found on PATH.';
    return envs.length
      ? `AWS CLI (${this.version ?? 'aws'}) in ${envs.map((e) => `${e.label} (${e.region})`).join(', ')}: aws_cli, read-only commands — the first choice for anything in AWS.`
      : 'AWS CLI: no AWS environments configured.';
  }

  health(): SourceHealthInfo {
    if (this.binPath === null) return { health: 'not_configured', detail: 'The AWS CLI (aws) is not installed or not on PATH' };
    if (!this.deps.envs().length) return { health: 'not_configured', detail: 'No AWS environments' };
    return { health: 'ok', detail: null };
  }

  async ready(): Promise<void> {
    await this.locate();
  }

  supersedes(): string[] {
    return this.health().health === 'ok' ? ['cw_'] : [];
  }

  private env(label: string): AwsEnv {
    const envs = this.deps.envs();
    const e = envs.find((x) => x.label.toLowerCase() === label.toLowerCase());
    if (!e) throw new Error(`Unknown AWS environment "${label}". Configured: ${envs.map((x) => x.label).join(', ') || 'none (Settings › On-call › AWS)'}`);
    return e;
  }

  /** Runs one checked command; resolves with stdout. */
  async run(label: string, raw: string[], signal?: AbortSignal): Promise<string> {
    const checked = checkAwsArgs(raw, this.deps.envs());
    const args = checked.args;
    const base = this.env(label);
    // A --profile / --region from the command (configured ones only) overrides the environment's.
    const e: AwsEnv = { ...base, profile: checked.profile ?? base.profile, region: checked.region ?? base.region };
    const bin = await this.locate();
    if (!bin) throw new Error('The AWS CLI (aws) is not installed or not on PATH; install AWS CLI v2');
    const env = cliBaseEnv(await this.deps.shellPath());
    // The profile decides the credentials: nothing from Brian's own environment may override it.
    for (const k of [
      'AWS_PROFILE',
      'AWS_DEFAULT_PROFILE',
      'AWS_ACCESS_KEY_ID',
      'AWS_SECRET_ACCESS_KEY',
      'AWS_SESSION_TOKEN',
      'AWS_REGION',
      'AWS_DEFAULT_REGION',
    ])
      delete env[k];
    env.AWS_PAGER = '';
    env.AWS_CLI_AUTO_PROMPT = 'off';
    const full = [...args, '--profile', e.profile, '--region', e.region, '--output', 'json', '--no-cli-pager'];
    return new Promise<string>((resolve, reject) => {
      const child = execFile(bin, full, { env, timeout: TIMEOUT_MS, maxBuffer: 20 * 1024 * 1024 }, (err, stdout, stderr) => {
        if (!err) {
          this.deps.onLogin(e, false);
          resolve(stdout);
          return;
        }
        const text = `${stderr}`.trim() || (err instanceof Error ? err.message : String(err));
        if (isCliSsoError(text)) {
          this.deps.onLogin(e, true);
          reject(
            new NeedsLoginError(
              `needs_login: the AWS SSO session for "${e.label}" (profile ${e.profile}) has expired. The user must run: aws sso login --profile ${e.profile}`,
              { command: `aws sso login --profile ${e.profile}`, profile: e.profile },
            ),
          );
          return;
        }
        reject(
          new Error(
            `aws ${args.slice(0, 2).join(' ')} (${e.label}) failed${(err as { code?: unknown }).code !== undefined ? ` (exit ${(err as { code?: unknown }).code})` : ''}: ${text.slice(0, 2000)}`,
          ),
        );
      });
      signal?.addEventListener('abort', () => child.kill('SIGTERM'), { once: true });
    });
  }

  tools(): ToolDef<never>[] {
    const tool: ToolDef<{ env: string; args: string[] }> = {
      name: 'aws_cli',
      description: [
        'Run one read-only AWS CLI v2 command in an AWS environment and get its JSON output (cut at 20,000 characters). Pass the command as an array of words without "aws",',
        'e.g. ["logs", "filter-log-events", "--log-group-name", "/app/orders", "--start-time", "1760000000000", "--filter-pattern", "ERROR", "--max-items", "50"],',
        '["logs", "start-query", ...] then ["logs", "get-query-results", "--query-id", "<id>"], ["cloudwatch", "get-metric-statistics", ...], ["ecs", "describe-services", ...],',
        '["rds", "describe-db-instances", "--db-instance-identifier", "orders"]. Brian adds --profile and --region from the environment (a --profile or --region of another configured environment is allowed) and always --output json; --query (JMESPath) is fine.',
        `Only these operations run, each with its own read flags: ${operationList()}.`,
        'Anything else, an unlisted flag, a positional argument and shell syntax (pipes, redirects) are refused; the error names the flags the operation takes.',
      ].join(' '),
      inputSchema: z.object({
        env: z.string().min(1).max(40).describe('AWS environment label, e.g. "prod"'),
        args: z.array(z.string().max(4000)).min(2).max(60).describe('The command after "aws", one word per item'),
      }),
      readOnly: true,
      source: 'oncall',
      timeoutMs: TIMEOUT_MS + 5000,
      run: async (i, ctx) => {
        const out = await this.run(i.env, i.args, ctx.signal);
        return truncateResult(`$ aws ${i.args.join(' ')}  [${i.env}]\n${out.trim() || '(no output)'}`);
      },
    };
    return [tool as unknown as ToolDef<never>];
  }
}
