import { execFile } from 'node:child_process';
import { z } from 'zod';
import type { AwsEnv } from '@shared/oncall';
import type { ToolDef } from '../../tools/registry';
import { cliBaseEnv, which } from '../../platform/shellEnv';
import { NeedsLoginError, truncateResult, type LogSource, type SourceHealthInfo } from './types';

const TIMEOUT_MS = 60_000;

/**
 * The allowlist: the only commands aws_cli runs. Read verbs (describe-*, get-*, list-*), the
 * CloudWatch Logs reads, and `sts get-caller-identity`; everything else is refused.
 */
const READ_PREFIXES = ['describe-', 'get-', 'list-'];
const READ_OPS = new Set(['filter-log-events', 'start-query', 'get-query-results', 'stop-query', 'tail']);

/**
 * Within the allowlist, reads that hand out secrets or credentials (or environment variables and
 * user data, where secrets usually live) are still refused: `get-*` covers get-secret-value too.
 */
const SECRET_READS = new Set([
  'secretsmanager get-secret-value',
  'ssm get-parameter',
  'ssm get-parameters',
  'ssm get-parameters-by-path',
  'ssm get-parameter-history',
  'lambda get-function',
  'lambda get-function-configuration',
  'ecs describe-task-definition',
  'glue get-connection',
  'glue get-connections',
  'cognito-idp describe-user-pool-client',
  'ec2 get-launch-template-data',
  'ec2 describe-launch-template-versions',
  'ec2 get-password-data',
  'apigateway get-api-key',
  'apigateway get-api-keys',
  'redshift get-cluster-credentials',
  'redshift get-cluster-credentials-with-iam',
  'redshift-serverless get-credentials',
  's3api get-object',
  's3api get-object-torrent',
  'sso get-role-credentials',
  'lightsail get-instance-access-details',
]);
const SECRET_WORDS = /password|token|secret|credential|login|decrypt|presign|export|session|auth-|access-key|key-pair|private-key|user-data/;
/** Services kept out entirely (configuration, credentials, keys); sts is limited to get-caller-identity. */
const CLOSED_SERVICES = new Set(['configure', 'sso', 'sso-oidc', 'kms', 'sts']);
/** Flags that read local files, change where requests go, or never end. --output is always json. */
const DENY_FLAGS = /^--(endpoint-url|cli-input-json|cli-input-yaml|debug|follow|ca-bundle|no-verify-ssl|cli-binary-format)(=|$)/;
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
  const allowed =
    (service === 'sts' && op === 'get-caller-identity') || (service !== 'sts' && (READ_OPS.has(op) || READ_PREFIXES.some((p) => op.startsWith(p))));
  if (!allowed)
    throw new Error(
      `aws ${service} ${op} isn't allowed: aws_cli only runs describe-*, get-*, list-*, logs filter-log-events / start-query / get-query-results / stop-query / tail, and sts get-caller-identity`,
    );
  if (CLOSED_SERVICES.has(service) && service !== 'sts')
    throw new Error(`aws ${service} is not available to Brian (credentials and configuration stay out of reach)`);
  if (SECRET_READS.has(`${service} ${op}`) || SECRET_WORDS.test(op))
    throw new Error(`aws ${service} ${op} can reveal secrets or credentials, so Brian doesn't run it`);
  return checkFlags(args, envs);
}

function checkFlags(args: string[], envs: Pick<AwsEnv, 'profile' | 'region'>[]): CheckedArgs {
  const out: string[] = args.slice(0, 2);
  let profile: string | null = null;
  let region: string | null = null;
  for (let i = 2; i < args.length; i++) {
    const a = args[i]!;
    const name = a.split('=')[0]!;
    if (DENY_FLAGS.test(a)) throw new Error(`${name} is not allowed`);
    if (/^(file|fileb):\/\//i.test(a) || /(^|=)(file|fileb):\/\//i.test(a)) throw new Error('Arguments may not read local files (file://)');
    if (/^--attribute(=|$)/.test(a) && args.some((x) => /^userData$/i.test(x)))
      throw new Error("Instance user data can hold secrets, so Brian doesn't read it");
    if (/^--with-decryption$/.test(a)) throw new Error('--with-decryption would print decrypted secrets');
    if (name === '--profile' || name === '--region' || name === '--output') {
      const value = a.includes('=') ? a.slice(a.indexOf('=') + 1) : args[++i];
      if (value === undefined || value.startsWith('--')) throw new Error(`${name} needs a value`);
      if (name === '--profile') {
        if (!envs.some((e) => e.profile === value))
          throw new Error(`--profile ${value} isn't one of the configured AWS environments (${[...new Set(envs.map((e) => e.profile))].join(', ') || 'none'})`);
        profile = value;
      } else if (name === '--region') {
        if (!envs.some((e) => e.region === value))
          throw new Error(`--region ${value} isn't one of the configured AWS environments (${[...new Set(envs.map((e) => e.region))].join(', ') || 'none'})`);
        region = value;
      }
      // --output: always json (Brian sets it).
      continue;
    }
    out.push(a);
  }
  if (args.some((a) => /^--include-values?$/.test(a))) throw new Error('--include-value(s) would print API key values');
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
 * and no pager; everything else, and reads that reveal secrets or mint credentials, is refused.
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
        'Only describe-*, get-*, list-*, logs filter-log-events / start-query / get-query-results / stop-query / tail and sts get-caller-identity run; anything else, anything that reveals secrets, and shell syntax (pipes, redirects) is refused.',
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
