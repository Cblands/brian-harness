import { execFile } from 'node:child_process';
import { testEnv } from '../../platform/testMode';
import { cliBaseEnv, which } from '../../platform/shellEnv';

export class GhError extends Error {
  constructor(
    readonly kind: 'missing' | 'auth' | 'other',
    message: string,
  ) {
    super(message);
  }
}

export type Exec = (args: string[], opts?: { maxBuffer?: number; input?: string }) => Promise<string>;

/** `partialData`: a GraphQL answer with errors and some data (gh exits 1) is returned, not thrown. */
export interface GhExecOpts {
  maxBuffer?: number;
  input?: string;
  partialData?: boolean;
}

const GH_TIMEOUT_MS = 60_000;

/**
 * A short, human description of a gh call for error messages: never the GraphQL query or
 * request bodies, which made failures unreadable.
 */
export function describeGhCall(args: string[]): string {
  const field = (name: string) => {
    for (let i = 0; i < args.length - 1; i++)
      if ((args[i] === '-f' || args[i] === '-F') && args[i + 1]!.startsWith(`${name}=`)) return args[i + 1]!.slice(name.length + 1);
    return null;
  };
  if (args[0] === 'api' && args[1] === 'graphql') {
    const q = field('q');
    if (q !== null) {
      const shown = q.replace(/^is:pr is:open archived:false\s*/, '');
      return `GitHub search "${shown}"${field('after') ? ' (a later page)' : ''}`;
    }
    const query = field('query') ?? '';
    const what = /reviewThreads\(first/.test(query)
      ? 'unresolved-comment counts'
      : /timelineItems/.test(query)
        ? 'review-request lookup'
        : /reviews\(last/.test(query)
          ? 'PR activity lookup'
          : /addPullRequestReviewThreadReply/.test(query)
            ? 'posting a reply'
            : /resolveReviewThread/.test(query)
              ? 'resolving a thread'
              : /node\(id:/.test(query)
                ? 'review threads lookup'
                : 'GitHub GraphQL request';
    const ids = args.filter((a, i) => args[i - 1] === '-f' && a.startsWith('ids[]=')).length;
    return ids ? `${what} (${ids} PR${ids === 1 ? '' : 's'})` : what;
  }
  if (args[0] === 'api') return `gh api ${args.find((a, i) => i > 0 && !a.startsWith('-') && args[i - 1] !== '-X' && args[i - 1] !== '--jq') ?? ''}`.trim();
  return `gh ${args
    .filter((a) => !a.startsWith('-'))
    .slice(0, 3)
    .join(' ')}`;
}

/** A readable failure: what was being done, then why (timeout, gh's own error, or the exit code). */
export function ghFailureMessage(
  args: string[],
  err: { killed?: boolean; signal?: string | null; code?: unknown },
  stdout: string,
  stderr: string,
  timeoutMs = GH_TIMEOUT_MS,
): string {
  const what = describeGhCall(args);
  if (err.killed || err.signal === 'SIGTERM') return `${what}: GitHub didn't answer within ${Math.round(timeoutMs / 1000)} s`;
  const detail = (stderr || stdout).trim().replace(/\s+\n/g, '\n');
  if (detail) return `${what}: ${detail.slice(0, 600)}`;
  return `${what}: gh exited with ${typeof err.code === 'number' ? `code ${err.code}` : 'an error'} and no message`;
}

/** One run of the `gh` binary on the user's PATH; failures become a GhError (missing, auth, or a readable message). */
export async function runGh(shellPath: () => Promise<string>, args: string[], opts: GhExecOpts = {}): Promise<string> {
  const path = await shellPath();
  // BRIAN_GH_BIN points at a scripted gh in end-to-end tests. It is a test switch: ignored outside a test run.
  const bin = testEnv('BRIAN_GH_BIN') || (await which('gh', path));
  if (!bin) throw new GhError('missing', 'gh is not installed (brew install gh)');
  return new Promise((resolve, reject) => {
    const child = execFile(
      bin,
      args,
      { env: cliBaseEnv(path), timeout: GH_TIMEOUT_MS, maxBuffer: opts.maxBuffer ?? 20 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (!err) return resolve(stdout);
        if (opts.partialData && /^\s*\{[\s\S]*"data"\s*:\s*\{/.test(`${stdout}`)) return resolve(`${stdout}`);
        const text = `${stderr || stdout}`.trim();
        if (/auth login|not logged in|authentication|401|bad credentials/i.test(text)) reject(new GhError('auth', 'gh is not logged in (run gh auth login)'));
        // Not err.message: for gh that's "Command failed: <the whole command line>", query included.
        else
          reject(new GhError('other', ghFailureMessage(args, err as { killed?: boolean; signal?: string | null; code?: unknown }, `${stdout}`, `${stderr}`)));
      },
    );
    if (opts.input !== undefined) child.stdin?.end(opts.input);
  });
}
