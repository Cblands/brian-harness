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

export const PIPELINE_TOOLS = { read: 'repo_read', grep: 'repo_grep', list: 'repo_list', diff: 'repo_diff', tests: 'run_tests' } as const;
const TEST_TIMEOUT_MS = 15 * 60_000;
const MAX_LINES = 1500;

/** A repo-relative path inside the checkout (symlinks resolved), or an error. */
async function inside(cwd: string, p: string): Promise<string> {
  const root = await realpath(cwd);
  const target = isAbsolute(p) ? p : resolve(root, p);
  const real = await realpath(target).catch(() => target);
  if (real !== root && !real.startsWith(root + sep)) throw new Error(`${p} is outside the repository; use paths relative to its root`);
  return real;
}

/**
 * Read-only repository tools for pipeline model turns on API accounts (`repo_read`,
 * `repo_grep`, `run_tests` and `repo_list`). Bound to the calling stage's
 * checkout through ToolCtx.runId; hidden from the chat and agent pickers. CLI accounts use
 * their own file tools in the same checkout instead.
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
        const r = await git(cwd, ['diff', '--numstat', base, 'HEAD'], { path });
        const files = r.stdout
          .split('\n')
          .filter(Boolean)
          .map((l) => l.split('\t'));
        return files.length ? files.map(([a, dl, f]) => `- ${f} (+${a} −${dl})`).join('\n') : 'No changes.';
      }
      const r = await git(cwd, ['diff', base, 'HEAD', '--', ...paths], { path });
      const out = r.stdout.trimEnd();
      if (!out) return `No changes to ${paths.join(', ')}.`;
      const numbered = numberDiff(out);
      return numbered.length > 60_000
        ? `${numbered.slice(0, 60_000)}\n… cut at 60,000 characters; ask for fewer files or read the file with repo_read`
        : numbered;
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
