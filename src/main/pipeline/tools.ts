import { realpath, readFile } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { z } from 'zod';
import type { ToolCtx, ToolRegistry } from '../tools/registry';
import { git } from '../platform/git';
import { numberDiff } from '../github/diff';

/** Where a pipeline stage's tools act: its read-only checkout of the PR head. */
export interface StageCheckout {
  cwd: string;
  testCommand: string | null;
  /** What the PR's changes are measured from (its merge base, or origin/<base>); repo_diff needs it. */
  base?: string | null;
}

export interface PipelineToolDeps {
  /** The checkout of the stage run calling the tool (ToolCtx.runId is the stage run id). */
  checkout(stageRunId: string): StageCheckout | null;
  shellPath(): Promise<string>;
  runCommand(cwd: string, command: string, opts: { timeoutMs: number; signal?: AbortSignal }): Promise<{ code: number; output: string; timedOut: boolean }>;
}

export const PIPELINE_TOOLS = {
  read: 'repo_read',
  grep: 'repo_grep',
  list: 'repo_list',
  diff: 'repo_diff',
  log: 'repo_log',
  show: 'repo_show',
  blame: 'repo_blame',
  tests: 'run_tests',
} as const;
const TEST_TIMEOUT_MS = 15 * 60_000;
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
    name: PIPELINE_TOOLS.tests,
    description: "Run the repository's configured test command in the pull request checkout. Returns the exit code and the end of the output.",
    inputSchema: z.object({}),
    readOnly: true,
    source: 'pipeline',
    hidden: true,
    timeoutMs: TEST_TIMEOUT_MS + 30_000,
    run: async (_i, ctx) => {
      const { cwd, testCommand } = where(ctx);
      if (!testCommand) return 'No test command is configured for this repository (Settings › Repos).';
      const r = await d.runCommand(cwd, testCommand, { timeoutMs: TEST_TIMEOUT_MS, signal: ctx.signal });
      return `$ ${testCommand}\n${r.timedOut ? 'Timed out' : `exit ${r.code}`}\n${r.output}`;
    },
  });
}
