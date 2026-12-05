import { realpath, readFile } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { z } from 'zod';
import type { ToolCtx, ToolRegistry } from '../tools/registry';
import { git } from '../platform/git';
import { numberDiff } from '../github/diff';

/** Where a pipeline stage's tools act: its checkout of the PR head. */
export interface StageCheckout {
  cwd: string;
  testCommand: string | null;
  lintCommand?: string | null;
  /** What the PR's changes are measured from (its merge base, or origin/<base>); repo_diff needs it. */
  base?: string | null;
  /** Aborted when the run that owns the checkout ends: a command still running there is stopped. */
  signal?: AbortSignal;
}

export interface PipelineToolDeps {
  /** The checkout of the stage run calling the tool (ToolCtx.runId is the stage run id). */
  checkout(stageRunId: string): StageCheckout | null;
  shellPath(): Promise<string>;
  /** Runs a repository command in the sandbox (WorktreeAgent.runCommand); throws while code.run is at Observe. */
  runCommand(cwd: string, command: string, opts: { timeoutMs: number; signal?: AbortSignal }): Promise<{ code: number; output: string; timedOut: boolean }>;
  /** How long `run_tests` and `run_lint` wait before answering "still running" (default four minutes). */
  answerWithinMs?: number;
}

export const PIPELINE_TOOLS = {
  read: 'repo_read',
  grep: 'repo_grep',
  list: 'repo_list',
  diff: 'repo_diff',
  log: 'repo_log',
  show: 'repo_show',
  blame: 'repo_blame',
  changes: 'repo_changes',
  tests: 'run_tests',
  lint: 'run_lint',
} as const;
/** Brian's git tools for a Claude Code agent, which has no shell: each is one git command with fixed options. */
export const AGENT_GIT_TOOLS = [PIPELINE_TOOLS.diff, PIPELINE_TOOLS.log, PIPELINE_TOOLS.show, PIPELINE_TOOLS.blame];

/** The tools of a Claude Code agent that edits a checkout: git, its own changes, and the repository's commands that are set. */
export function codingAgentTools(c: { base?: string | null; testCommand?: string | null; lintCommand?: string | null }): string[] {
  return [
    ...(c.base ? [PIPELINE_TOOLS.diff] : []),
    PIPELINE_TOOLS.log,
    PIPELINE_TOOLS.show,
    PIPELINE_TOOLS.blame,
    PIPELINE_TOOLS.changes,
    ...(c.testCommand ? [PIPELINE_TOOLS.tests] : []),
    ...(c.lintCommand ? [PIPELINE_TOOLS.lint] : []),
  ];
}

const TEST_TIMEOUT_MS = 15 * 60_000;
/**
 * A test run can take longer than a client waits for one tool call (Claude Code's connection to Brian's
 * server gives up after some minutes). So the tool answers within this time, with the result or with
 * "still running", and the next call waits for the same run.
 */
const ANSWER_WITHIN_MS = 4 * 60_000;
const MAX_LINES = 1500;
const MAX_GIT_CHARS = 60_000;

/**
 * Flags for the git calls that print file content. The checkout's .gitattributes can name a diff
 * driver, and a driver set up in the user's git config is a program: these keep git from running
 * one on a pull request's files (blame takes --no-textconv only).
 */
const PLAIN = ['--no-color', '--no-ext-diff', '--no-textconv'];

/**
 * A commit as these tools accept it: a hex id, or HEAD with ~n / ^ steps. Nothing else reaches
 * git as a revision, so a value can never be read as an option or as some other kind of ref.
 */
const commit = z.string().regex(/^([0-9a-f]{7,40}|HEAD)([~^]\d{0,4})*$/i, 'Give a commit id (7 to 40 hex characters) or HEAD, optionally followed by ~n or ^');

const cut = (text: string, hint: string) => (text.length > MAX_GIT_CHARS ? `${text.slice(0, MAX_GIT_CHARS)}\n… cut at 60,000 characters; ${hint}` : text);

/** A repo-relative path inside the checkout (symlinks resolved), or an error. */
async function inside(cwd: string, p: string): Promise<string> {
  const root = await realpath(cwd);
  const target = isAbsolute(p) ? p : resolve(root, p);
  const real = await realpath(target).catch(() => target);
  if (real !== root && !real.startsWith(root + sep)) throw new Error(`${p} is outside the repository; use paths relative to its root`);
  return real;
}

/**
 * Read-only repository tools bound to one checkout through ToolCtx.runId, hidden from the chat
 * and agent pickers. Model turns on API accounts read the checkout with them. Claude Code agents
 * have their own file tools and use only the git ones (`repo_diff`, `repo_log`, `repo_show`,
 * `repo_blame`): each runs one git command with fixed options, so an agent that reads a pull
 * request never gets a shell to run git in, where options such as `--output` write files.
 */
export function registerPipelineTools(registry: Pick<ToolRegistry, 'register'>, d: PipelineToolDeps): void {
  const where = (ctx: ToolCtx): StageCheckout => {
    const c = ctx.runId ? d.checkout(ctx.runId) : null;
    if (!c) throw new Error('This tool only works inside a pipeline stage or a discussion of a PR');
    return c;
  };
  registry.register({
    name: PIPELINE_TOOLS.read,
    description: 'Read a file of the pull request checkout, with line numbers. Optionally a line range.',
    inputSchema: z.object({ path: z.string().min(1), start_line: z.number().int().positive().optional(), end_line: z.number().int().positive().optional() }),
    readOnly: true,
    source: 'pipeline',
    hidden: true,
    run: async (i, ctx) => {
      const { cwd } = where(ctx);
      const file = await inside(cwd, i.path);
      const lines = (await readFile(file, 'utf8')).split('\n');
      const from = Math.max(1, i.start_line ?? 1);
      const to = Math.min(lines.length, i.end_line ?? from + MAX_LINES - 1, from + MAX_LINES - 1);
      const body = lines
        .slice(from - 1, to)
        .map((l, k) => `${String(from + k).padStart(6)}  ${l}`)
        .join('\n');
      return `${relative(await realpath(cwd), file)} (lines ${from}–${to} of ${lines.length})\n${body}`;
    },
  });
  registry.register({
    name: PIPELINE_TOOLS.grep,
    description: 'Search the pull request checkout with a regular expression (git grep -E); optionally only under a path. Returns path:line:text.',
    inputSchema: z.object({ pattern: z.string().min(1), path: z.string().optional(), ignore_case: z.boolean().optional() }),
    readOnly: true,
    source: 'pipeline',
    hidden: true,
    run: async (i, ctx) => {
      const { cwd } = where(ctx);
      if (i.path) await inside(cwd, i.path);
      const r = await git(cwd, ['grep', '-n', '-I', '-E', ...(i.ignore_case ? ['-i'] : []), '-e', i.pattern, '--', ...(i.path ? [i.path] : [])], {
        path: await d.shellPath(),
        allowFail: true,
      });
      if (r.code === 1) return 'No matches.';
      if (r.code !== 0) throw new Error(r.stderr.trim() || 'git grep failed');
      const lines = r.stdout.split('\n').filter(Boolean);
      return lines.length > 300 ? `${lines.slice(0, 300).join('\n')}\n… ${lines.length - 300} more matches; narrow the pattern or path` : lines.join('\n');
    },
  });
  registry.register({
    name: PIPELINE_TOOLS.diff,
    description:
      "The pull request's changes to a file (or a list of files), numbered: new-file line numbers, L<n> for removed lines. Without a path: the changed files with their sizes.",
    inputSchema: z.object({ path: z.union([z.string().min(1), z.array(z.string().min(1)).min(1).max(20)]).optional() }),
    readOnly: true,
    source: 'pipeline',
    hidden: true,
    run: async (i, ctx) => {
      const { cwd, base } = where(ctx);
      if (!base) throw new Error('The base of this pull request is unknown; read the files with repo_read instead');
      const paths = i.path ? (Array.isArray(i.path) ? i.path : [i.path]) : [];
      for (const p of paths) await inside(cwd, p);
      const path = await d.shellPath();
      if (!paths.length) {
        const r = await git(cwd, ['diff', ...PLAIN, '--numstat', base, 'HEAD'], { path });
        const files = r.stdout
          .split('\n')
          .filter(Boolean)
          .map((l) => l.split('\t'));
        return files.length ? files.map(([a, dl, f]) => `- ${f} (+${a} −${dl})`).join('\n') : 'No changes.';
      }
      const r = await git(cwd, ['diff', ...PLAIN, base, 'HEAD', '--', ...paths], { path });
      const out = r.stdout.trimEnd();
      if (!out) return `No changes to ${paths.join(', ')}.`;
      return cut(numberDiff(out), 'ask for fewer files or read the file with repo_read');
    },
  });
  registry.register({
    name: PIPELINE_TOOLS.log,
    description:
      'Commit history of the pull request checkout, newest first: id, date, author and subject. Optionally only commits that touched a path, or only the commits of this pull request.',
    inputSchema: z.object({ path: z.string().min(1).optional(), pr_only: z.boolean().optional(), max: z.number().int().min(1).max(100).optional() }),
    readOnly: true,
    source: 'pipeline',
    hidden: true,
    run: async (i, ctx) => {
      const { cwd, base } = where(ctx);
      if (i.path) await inside(cwd, i.path);
      if (i.pr_only && !base) throw new Error('The base of this pull request is unknown; leave pr_only out');
      const range = i.pr_only ? [`${base}..HEAD`] : [];
      const args = ['log', '--no-color', '--date=short', '--format=%h %ad %an: %s', `-n${i.max ?? 30}`, ...range, '--', ...(i.path ? [i.path] : [])];
      return (await git(cwd, args, { path: await d.shellPath() })).stdout.trimEnd() || 'No commits.';
    },
  });
  registry.register({
    name: PIPELINE_TOOLS.show,
    description: 'One commit of the pull request checkout: its message and the files it changed. With a path: its changes to that file.',
    inputSchema: z.object({ commit, path: z.string().min(1).optional() }),
    readOnly: true,
    source: 'pipeline',
    hidden: true,
    run: async (i, ctx) => {
      const { cwd } = where(ctx);
      if (i.path) await inside(cwd, i.path);
      const view = i.path ? ['--format=%h %ad %an: %s'] : ['--stat', '--format=%H%nAuthor: %an%nDate: %ad%n%n%B'];
      const args = ['show', ...PLAIN, '--date=short', ...view, '--end-of-options', i.commit, '--', ...(i.path ? [i.path] : [])];
      const r = await git(cwd, args, { path: await d.shellPath(), allowFail: true });
      if (r.code !== 0) throw new Error(r.stderr.trim().split('\n')[0] || 'git show failed');
      return cut(r.stdout.trimEnd(), 'ask for one file with path');
    },
  });
  registry.register({
    name: PIPELINE_TOOLS.blame,
    description: 'Who last changed each line of a file in the pull request checkout (commit id, author, date), for a range of at most 400 lines.',
    inputSchema: z.object({ path: z.string().min(1), start_line: z.number().int().positive().optional(), end_line: z.number().int().positive().optional() }),
    readOnly: true,
    source: 'pipeline',
    hidden: true,
    run: async (i, ctx) => {
      const { cwd } = where(ctx);
      await inside(cwd, i.path);
      const from = i.start_line ?? 1;
      const to = Math.min(i.end_line ?? from + 399, from + 399);
      if (to < from) throw new Error('end_line is before start_line');
      const r = await git(cwd, ['blame', '--no-textconv', '--date=short', `-L${from},${to}`, '--', i.path], {
        path: await d.shellPath(),
        allowFail: true,
      });
      if (r.code !== 0) throw new Error(r.stderr.trim().split('\n')[0] || 'git blame failed');
      return r.stdout.trimEnd();
    },
  });
  registry.register({
    name: PIPELINE_TOOLS.list,
    description: 'List the files of the pull request checkout under a path (default: the whole repository).',
    inputSchema: z.object({ path: z.string().optional() }),
    readOnly: true,
    source: 'pipeline',
    hidden: true,
    run: async (i, ctx) => {
      const { cwd } = where(ctx);
      if (i.path) await inside(cwd, i.path);
      const out = (await git(cwd, ['ls-files', '--', ...(i.path ? [i.path] : [])], { path: await d.shellPath() })).stdout.split('\n').filter(Boolean);
      return out.length > 1000 ? `${out.slice(0, 1000).join('\n')}\n… ${out.length - 1000} more files` : out.join('\n') || 'No files.';
    },
  });
  registry.register({
    name: PIPELINE_TOOLS.changes,
    description:
      'The uncommitted changes in the checkout (yours, when you are editing it): the files changed, or with a path the change to that file against the last commit.',
    inputSchema: z.object({ path: z.string().min(1).optional() }),
    readOnly: true,
    source: 'pipeline',
    hidden: true,
    run: async (i, ctx) => {
      const { cwd } = where(ctx);
      const path = await d.shellPath();
      if (!i.path) return (await git(cwd, ['status', '--porcelain', '--untracked-files=all'], { path })).stdout.trimEnd() || 'No uncommitted changes.';
      await inside(cwd, i.path);
      const out = (await git(cwd, ['diff', ...PLAIN, 'HEAD', '--', i.path], { path })).stdout.trimEnd();
      return out ? cut(out, 'read the file instead') : `No uncommitted change to ${i.path} (a new file is not shown here; read it).`;
    },
  });

  // One run per checkout and command: a second call while it runs waits for the same run.
  const running = new Map<string, Promise<string>>();
  const answerWithin = d.answerWithinMs ?? ANSWER_WITHIN_MS;
  const runRepoCommand = async (checkout: StageCheckout, command: string): Promise<string> => {
    const key = `${checkout.cwd}\n${command}`;
    let run = running.get(key);
    if (!run) {
      run = d
        .runCommand(checkout.cwd, command, { timeoutMs: TEST_TIMEOUT_MS, signal: checkout.signal })
        .then(
          (r) => `$ ${command}\n${r.timedOut ? 'Timed out' : `exit ${r.code}`}\n${r.output}`,
          (e) => (e instanceof Error ? e.message : String(e)),
        )
        .finally(() => running.delete(key));
      running.set(key, run);
    }
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<null>((resolve) => (timer = setTimeout(() => resolve(null), answerWithin)));
    const out = await Promise.race([run, late]);
    clearTimeout(timer);
    return out ?? `$ ${command}\nStill running after ${Math.round(answerWithin / 60_000)} minutes. Call this tool again to wait for the result.`;
  };
  const commandTool = (name: string, what: string, pick: (c: StageCheckout) => string | null | undefined) =>
    registry.register({
      name,
      description: `Run the repository's configured ${what} command in the checkout, in a sandbox with no network and no home folder. Returns the exit code and the end of the output; a long run answers "still running", and calling again waits for it.`,
      inputSchema: z.object({}),
      readOnly: true,
      source: 'pipeline',
      hidden: true,
      timeoutMs: answerWithin + 30_000,
      run: async (_i, ctx) => {
        const checkout = where(ctx);
        const command = pick(checkout);
        if (!command) return `No ${what} command is configured for this repository (Settings › Repos).`;
        return runRepoCommand(checkout, command);
      },
    });
  commandTool(PIPELINE_TOOLS.tests, 'test', (c) => c.testCommand);
  commandTool(PIPELINE_TOOLS.lint, 'lint', (c) => c.lintCommand);
}
