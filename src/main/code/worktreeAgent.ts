import { execFile } from 'node:child_process';
import { mkdir, rm } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { redactSecrets } from '@shared/redact';
import type { Account, StreamEvent, UsageReport } from '@shared/types';
import { UNTRUSTED_RULE } from '@shared/untrusted';
import type { ClaudeCliBackend } from '../backends/claude-cli';
import type { CodexCliBackend } from '../backends/codex-cli';
import type { McpLaunch } from '../backends/types';
import type { Repos } from '../db/repos/index';
import { git } from '../platform/git';
import type { ExecCtx } from '../autonomy/proposals';
import { JobCancelled, type JobHandle } from '../jobs/jobs';
import { cliBaseEnv } from '../platform/shellEnv';
import { ensureRepoClone } from '../github/workspace';
import { readGitHubSettings } from '../github/monitor';
import { toolSummary } from '../github/jobLog';
import type { GhClient } from '../github/client';
import { scopeAgentPermissions } from './agentPermissions';
import { removeSandboxDirs, sandboxedCommand } from './sandbox';
import { assertWorktreeLink, stageAll, worktreeStatus } from './worktreeGit';

/** The task kind that switches repository commands on: at Observe Brian runs none. */
export const CODE_RUN = 'code.run';
export const CODE_RUN_OFF = `${CODE_RUN} is set to Observe, so Brian runs no setup, test or lint command. Raise it in Settings › Autonomy.`;

/** What an agent's repository tools act on: its checkout, and the commands `run_tests` and `run_lint` run there. */
export interface AgentCheckout {
  cwd: string;
  /** What the pull request's changes are measured from (repo_diff needs it). */
  base: string | null;
  testCommand?: string | null;
  lintCommand?: string | null;
}

/** Brian's tools for one Claude Code run, bound to its checkout; close() ends the session. */
export type AgentToolSession = (checkout: AgentCheckout, tools: string[]) => Promise<{ launch: McpLaunch; close(): void }>;

export interface WorktreeAgentDeps {
  repos: Repos;
  gh: Pick<GhClient, 'cloneRepo'>;
  userDataDir: string;
  shellPath(): Promise<string>;
  claude: Pick<ClaudeCliBackend, 'agent'>;
  /** Opens Brian's repository tools for a Claude Code run, which has no shell of its own (see wireAgentTools). */
  agentTools?: AgentToolSession;
  /** Codex as a coding agent; without it only Claude Code accounts can run. */
  codex?: Pick<CodexCliBackend, 'agent'> | null;
  /** Records the run's usage against the account; returns its cost when known. */
  recordUsage(account: Account, modelId: string | null, servedModel: string | undefined, usage: UsageReport): number | void;
  /** The subscription's limit windows as the CLI reports them on the way (failover reads them). */
  recordWindow?(account: Account, w: { kind: string; label?: string | null; resetsAt: number | null; remaining?: number | null; status: string | null }): void;
}

export interface BranchWorktree {
  repoPath: string;
  worktree: string;
  /** The commit checked out (origin's head of the branch). */
  head: string;
}

export interface AgentRunOptions {
  cwd: string;
  prompt: string;
  model: string | null;
  /** Appended to the CLI's own system prompt (Claude Code) / developer instructions (Codex). */
  system: string;
  /** Claude Code's own tools for this run: file tools only, never a shell. Each is also allowed, scoped to the run's folders. */
  tools: string[];
  /** Folders besides `cwd` the agent may read (and, with Edit/Write, change): other repos' checkouts. */
  addDirs?: string[];
  /**
   * Claude Code: Brian's tools for this run, by name (git with fixed arguments, `run_tests`, `run_lint`),
   * bound to `cwd`. Codex runs ignore it: Codex runs commands itself, inside its own sandbox.
   */
  repoTools?: { names: string[] } & Omit<AgentCheckout, 'cwd'>;
  effort?: string | null;
  /** Codex: its commands may write `cwd` and read the toolchains on PATH; otherwise they only read the run's folders. */
  writable: boolean;
  timeoutMs: number;
  /** Shown in errors ("The <label> did not finish within …"). */
  label: string;
  /** Progress line while it works ("<progress> (N tool calls)"); default: the label. */
  progress?: string;
}

export type AgentRunResult =
  | {
      ok: true;
      /** Everything the agent wrote. */
      text: string;
      /** What it wrote after its last tool call (its final answer). */
      final: string;
      servedModel?: string;
      toolCalls: number;
      /** Every tool call's name and input, in order (reviews check which files were read). */
      toolUses: { name: string; input: unknown }[];
      costUsd: number;
    }
  | { ok: false; error: string; retryable: boolean; costUsd: number };

/** Claude Code's own tools for an agent that reads a checkout, and for one that edits it. Never a shell. */
export const READ_TOOLS = ['Read', 'Glob', 'Grep'];
export const EDIT_TOOLS = ['Read', 'Edit', 'Write', 'Glob', 'Grep'];

/** How an agent reaches git and the repository's commands: Brian's tools (Claude Code), or its own sandboxed shell (Codex). */
export type AgentVia = 'tools' | 'shell';
export const agentVia = (account: Pick<Account, 'kind' | 'family'>): AgentVia => (agentKind(account) === 'codex' ? 'shell' : 'tools');

/** Which CLI agent an account runs (Claude Code or Codex), or null when it can't run one. */
export function agentKind(account: Pick<Account, 'kind' | 'family'>): 'claude' | 'codex' | null {
  if (account.kind !== 'cli') return null;
  return account.family === 'anthropic' ? 'claude' : 'codex';
}

/**
 * A coding agent in a throwaway git worktree: Brian's clone of the
 * repo (or the user's mapped checkout's objects), a worktree per job under the data folder (the
 * user's checkout is never touched), a Claude Code or Codex run with tools in it, verification
 * commands, a local commit by Brian, and a plain push that only a `github.push` proposal
 * executor calls. Used by conflict resolution and the pipeline's apply/CI stages.
 *
 * Code from the checkout runs in two places only, both sandboxed: `runCommand` (the repository's
 * setup, lint and test commands, see sandbox.ts) and a Codex agent's own commands (Codex's sandbox).
 * A Claude Code agent has no shell. Brian's own git calls here run outside a sandbox, so they check
 * first that the checkout's link to its clone is the one git made (`gitLink`).
 */
export class WorktreeAgent {
  constructor(private readonly deps: WorktreeAgentDeps) {}

  ensureRepo(repo: string, progress: (text: string) => void): Promise<string> {
    return ensureRepoClone(this.deps, repo, progress);
  }

  worktreePath(repo: string, number: number, tag: string): string {
    return join(this.deps.userDataDir, 'worktrees', `${repo.replace('/', '__')}-${number}-${tag}`);
  }

  /**
   * Fetches the branch (and optionally the base) and adds a detached worktree at origin's
   * head of the branch. Pushing `HEAD:refs/heads/<branch>` later is a plain fast-forward.
   */
  async branchWorktree(
    pr: { repo: string; number: number; headRef: string; baseRef?: string | null },
    tag: string,
    progress: (text: string) => void,
  ): Promise<BranchWorktree> {
    const path = await this.deps.shellPath();
    const repoPath = await this.ensureRepo(pr.repo, progress);
    const refs = [`+refs/heads/${pr.headRef}:refs/remotes/origin/${pr.headRef}`];
    if (pr.baseRef) refs.unshift(`+refs/heads/${pr.baseRef}:refs/remotes/origin/${pr.baseRef}`);
    progress(pr.baseRef ? `Fetching ${pr.baseRef} and ${pr.headRef}` : `Fetching ${pr.headRef}`);
    await git(repoPath, ['fetch', '--no-tags', 'origin', ...refs], { path });
    const worktree = this.worktreePath(pr.repo, pr.number, tag);
    await mkdir(join(worktree, '..'), { recursive: true });
    await git(repoPath, ['worktree', 'add', '--detach', worktree, `origin/${pr.headRef}`], { path });
    const head = (await git(worktree, ['rev-parse', 'HEAD'], { path })).stdout.trim();
    return { repoPath, worktree, head };
  }

  /** A detached worktree of origin's `branch` at `dest` (fetched first); for work that isn't on a PR yet. */
  async detachedWorktree(repo: string, branch: string, dest: string, progress: (text: string) => void): Promise<BranchWorktree> {
    const path = await this.deps.shellPath();
    const repoPath = await this.ensureRepo(repo, progress);
    progress(`Fetching ${repo} ${branch}`);
    await git(repoPath, ['fetch', '--no-tags', 'origin', `+refs/heads/${branch}:refs/remotes/origin/${branch}`], { path });
    await mkdir(join(dest, '..'), { recursive: true });
    await git(repoPath, ['worktree', 'add', '--detach', dest, `origin/${branch}`], { path });
    const head = (await git(dest, ['rev-parse', 'HEAD'], { path })).stdout.trim();
    return { repoPath, worktree: dest, head };
  }

  /** The commit a worktree is at. */
  async headOf(cwd: string): Promise<string> {
    await this.gitLink(cwd);
    return (await git(cwd, ['rev-parse', 'HEAD'], { path: await this.deps.shellPath() })).stdout.trim();
  }

  /**
   * A push sends the commit its proposal named, and only while the worktree still holds it: whatever
   * changed the worktree after the proposal was shown is not pushed under that approval.
   */
  private async pinned(cwd: string, sha: string): Promise<void> {
    const head = await this.headOf(cwd);
    if (head !== sha) throw new Error(`The worktree is at ${head.slice(0, 12)}, not at ${sha.slice(0, 12)}, the commit this push was proposed for`);
  }

  /** Plain push of commit `sha` to a new branch (never forced), audited under `taskKind`. */
  async pushNewBranch(cwd: string, branch: string, sha: string, ctx: ExecCtx, audit: { taskKind: string; action: Record<string, unknown> }): Promise<void> {
    const path = await this.deps.shellPath();
    const spec = `${sha}:refs/heads/${branch}`;
    const rec = {
      actor: ctx.actor,
      taskKind: audit.taskKind,
      integration: 'github',
      action: { ...audit.action, push: spec },
      proposalId: ctx.proposalId,
    };
    ctx.job.log(`git push origin ${spec} (new branch, never forced)`);
    try {
      await this.pinned(cwd, sha);
      await git(cwd, ['push', '--no-recurse-submodules', 'origin', spec], { path });
    } catch (e) {
      this.deps.repos.audit.record({ ...rec, result: 'error', detail: e instanceof Error ? e.message : String(e) });
      throw e;
    }
    this.deps.repos.audit.record({ ...rec, result: 'ok' });
  }

  async remove(repoPath: string | null, worktree: string | null): Promise<void> {
    if (!worktree) return;
    const path = await this.deps.shellPath();
    if (repoPath) await git(repoPath, ['worktree', 'remove', '--force', worktree], { path, allowFail: true });
    await rm(worktree, { recursive: true, force: true });
    await removeSandboxDirs(worktree).catch(() => {});
  }

  /** The clone's git folder when `dir` is a worktree of it (git in a worktree reads it), else null. */
  private async cloneGitDir(dir: string): Promise<string | null> {
    const path = await this.deps.shellPath();
    const r = await git(dir, ['rev-parse', '--path-format=absolute', '--git-common-dir'], { path, allowFail: true }).catch(() => null);
    const gitDir = r?.code === 0 ? r.stdout.trim() : '';
    return gitDir && !gitDir.startsWith(`${dir}/`) ? gitDir : null;
  }

  /** What a Codex run reads besides its working folder: the added folders, and for each worktree its clone's git folder. */
  private async codexReadDirs(opts: Pick<AgentRunOptions, 'cwd' | 'addDirs'>): Promise<string[]> {
    const dirs = new Set(opts.addDirs ?? []);
    for (const dir of [opts.cwd, ...(opts.addDirs ?? [])]) {
      const gitDir = await this.cloneGitDir(dir);
      if (gitDir) dirs.add(gitDir);
    }
    return [...dirs];
  }

  /** Refuses a checkout whose link to its clone is no longer the one git made (see worktreeGit.ts). */
  private gitLink(cwd: string): Promise<void> {
    return assertWorktreeLink(cwd, {
      clonesDir: join(this.deps.userDataDir, 'repos'),
      mapped: Object.values(readGitHubSettings(this.deps.repos).localRepos),
    });
  }

  /** Runs one agent (Claude Code or Codex, by account) in `opts.cwd`, logging to the job. */
  async run(account: Account, opts: AgentRunOptions, job: JobHandle): Promise<AgentRunResult> {
    job.check(); // stopped while the worktree was being prepared: don't start an agent
    const kind = agentKind(account);
    if (!kind)
      return { ok: false, error: `${account.label} can't run a coding agent (needs a Claude Code or Codex subscription account)`, retryable: true, costUsd: 0 };
    if (kind === 'codex' && !this.deps.codex) return { ok: false, error: 'Codex agents are not available here', retryable: true, costUsd: 0 };
    const timeout = AbortSignal.timeout(opts.timeoutMs);
    const signal = AbortSignal.any([job.signal, timeout]);
    let text = '';
    let final = '';
    let pending = '';
    let served: string | undefined;
    let tools = 0;
    const toolUses: { name: string; input: unknown }[] = [];
    let costUsd = 0;
    const flush = () => {
      if (pending.trim()) job.log(pending.trim(), 'agent');
      pending = '';
    };
    // Read/Edit/Write only inside the run's folders; credentials denied (agentPermissions.ts).
    const scope = scopeAgentPermissions({ allowedTools: opts.tools, dirs: [opts.cwd, ...(opts.addDirs ?? [])], dataDir: this.deps.userDataDir });
    // Claude Code has no shell here: git, the tests and the linter are Brian's tools, bound to this checkout.
    const { names = [], ...checkout } = (kind === 'claude' && opts.repoTools) || { base: null };
    if (names.length && !this.deps.agentTools)
      return { ok: false, error: "Brian's repository tools are not available for agents here", retryable: false, costUsd: 0 };
    const session = names.length ? await this.deps.agentTools!({ ...checkout, cwd: opts.cwd }, names) : null;
    // Every agent run reads files, diffs and tool output it did not write: the rule for those goes with every system prompt.
    const system = `${opts.system}\n\n${UNTRUSTED_RULE}`;
    const events: AsyncIterable<StreamEvent> =
      kind === 'claude'
        ? this.deps.claude.agent(
            account,
            {
              cwd: opts.cwd,
              prompt: opts.prompt,
              model: opts.model,
              appendSystem: system,
              allowedTools: scope.allowedTools,
              tools: opts.tools,
              settingsAllow: scope.allow,
              settingsDeny: scope.deny,
              ...(opts.addDirs?.length ? { addDirs: opts.addDirs } : {}),
              ...(session ? { mcp: session.launch } : {}),
              effort: opts.effort ?? null,
            },
            signal,
          )
        : this.deps.codex!.agent(
            account,
            {
              cwd: opts.cwd,
              prompt: opts.prompt,
              model: opts.model,
              system,
              writable: opts.writable,
              effort: opts.effort ?? null,
              readDirs: await this.codexReadDirs(opts),
            },
            signal,
          );
    try {
      for await (const ev of events) {
        if (ev.type === 'text_delta') {
          text += ev.text;
          final += ev.text;
          pending += ev.text;
        } else if (ev.type === 'tool_use') {
          flush();
          tools++;
          toolUses.push({ name: ev.name, input: ev.input });
          final = '';
          job.log(`${ev.name} ${toolSummary(ev.input, opts.cwd)}`.trim(), 'tool');
          if (tools % 5 === 0) job.progress(`${opts.progress ?? opts.label} (${tools} tool calls)`);
        } else if (ev.type === 'tool_result' && ev.isError) job.log(`Tool error: ${ev.output.slice(0, 1000)}`, 'warn');
        else if (ev.type === 'usage') {
          const c = this.deps.recordUsage(account, opts.model, served, ev.usage);
          costUsd += typeof c === 'number' ? c : (ev.usage.reportedCostUsd ?? 0);
          job.log(
            `Usage: ${ev.usage.input + ev.usage.cacheRead + ev.usage.cacheWrite} input / ${ev.usage.output} output tokens${ev.usage.reportedCostUsd !== undefined ? ` ($${ev.usage.reportedCostUsd.toFixed(3)} API-equivalent)` : ''}`,
          );
        } else if (ev.type === 'rate_limit_window') this.deps.recordWindow?.(account, ev);
        else if (ev.type === 'done') served = ev.servedModel ?? served;
        else if (ev.type === 'rate_limited') {
          flush();
          return { ok: false, error: `${account.label} hit its usage limit: ${ev.message}`, retryable: true, costUsd };
        } else if (ev.type === 'error') {
          flush();
          if (job.signal.aborted) throw new JobCancelled();
          if (timeout.aborted)
            return { ok: false, error: `The ${opts.label} did not finish within ${Math.round(opts.timeoutMs / 60_000)} minutes`, retryable: false, costUsd };
          return { ok: false, error: ev.message, retryable: ev.kind === 'auth' || ev.kind === 'unavailable', costUsd };
        }
      }
    } catch (e) {
      flush();
      if (job.signal.aborted) throw new JobCancelled();
      throw e;
    } finally {
      session?.close();
    }
    flush();
    job.log(`Agent finished after ${tools} tool call${tools === 1 ? '' : 's'}`);
    return { ok: true, text, final: final.trim(), servedModel: served, toolCalls: tools, toolUses, costUsd };
  }

  /** Whether Brian may run a repository's commands at all (the `code.run` task kind is above Observe). */
  canRunCode(): boolean {
    return this.deps.repos.autonomy.atLeast(CODE_RUN, 'propose');
  }

  /**
   * Runs a repository command (setup, lint, test) in the worktree, in the sandbox (sandbox.ts): no
   * home folder, no credentials, and no network beyond this Mac unless `network` is set, which only
   * setup does. Refused while `code.run` is at Observe.
   * Output is capped (the tail is kept: that's where test runners put failures).
   *
   * Every command that was started leaves a row in the audit log, like a write to GitHub does:
   * the command, the checkout it ran in, whether it had network, and how it ended.
   */
  async runCommand(
    cwd: string,
    command: string,
    opts: { timeoutMs: number; signal?: AbortSignal; maxChars?: number; network?: boolean },
  ): Promise<{ code: number; output: string; timedOut: boolean }> {
    if (!this.canRunCode()) throw new Error(CODE_RUN_OFF);
    const path = await this.deps.shellPath();
    const max = opts.maxChars ?? 30_000;
    const boxed = sandboxedCommand({ cwd, command, base: cliBaseEnv(path), network: opts.network, gitDir: await this.cloneGitDir(cwd) });
    const started = Date.now();
    const record = (code: number, timedOut: boolean, stopped: boolean) => {
      const seconds = ((Date.now() - started) / 1000).toFixed(1);
      this.deps.repos.audit.record({
        actor: 'agent',
        taskKind: CODE_RUN,
        integration: 'code',
        // The command is the user's own text and may set a variable inline (`DATABASE_URL=... npm test`): tokens with a known shape are replaced.
        action: { command: redactSecrets(command, { code: true }).slice(0, 2000), checkout: basename(cwd), network: !!opts.network },
        result: code === 0 ? 'ok' : 'error',
        detail: timedOut ? `timed out after ${seconds} s` : stopped ? `stopped after ${seconds} s` : `exit ${code} after ${seconds} s`,
      });
    };
    return new Promise((resolve) => {
      const child = execFile(
        boxed.file,
        boxed.args,
        { cwd, env: boxed.env, timeout: opts.timeoutMs, maxBuffer: 64 * 1024 * 1024, signal: opts.signal },
        (err, stdout, stderr) => {
          const all = `${stdout}${stderr ? `\n${stderr}` : ''}`.trim();
          const output = all.length > max ? `… (${all.length - max} earlier characters)\n${all.slice(-max)}` : all;
          const e = err as (NodeJS.ErrnoException & { code?: unknown; killed?: boolean }) | null;
          const code = !e ? 0 : typeof e.code === 'number' ? e.code : 1;
          const timedOut = !!e?.killed && !opts.signal?.aborted;
          record(code, timedOut, !!opts.signal?.aborted);
          resolve({ code, output, timedOut });
        },
      );
      child.stdin?.end();
    });
  }

  /** The last commit of a worktree as text: its file list, or its patch (capped). */
  async showHead(cwd: string, what: 'stat' | 'patch', maxChars = 30_000): Promise<string> {
    await this.gitLink(cwd);
    const args = ['show', '--no-color', '--no-ext-diff', '--no-textconv', ...(what === 'stat' ? ['--stat'] : []), '--format=', 'HEAD'];
    const out = (await git(cwd, args, { path: await this.deps.shellPath() })).stdout.trim();
    return out.length > maxChars ? `${out.slice(0, maxChars)}\n… (${out.length - maxChars} more characters)` : out;
  }

  /** Paths with uncommitted changes in the worktree (tracked and untracked). */
  async changedFiles(cwd: string): Promise<string[]> {
    await this.gitLink(cwd);
    const path = await this.deps.shellPath();
    const out = await worktreeStatus(cwd, path);
    return out
      .split('\n')
      .filter(Boolean)
      .map((l) => l.slice(3).replace(/^.* -> /, ''));
  }

  /**
   * Stages everything and commits as the user's git identity (hooks skipped); null when there
   * was nothing to commit.
   */
  async commitAll(cwd: string, message: string[]): Promise<string | null> {
    await this.gitLink(cwd);
    const path = await this.deps.shellPath();
    await stageAll(cwd, path);
    const staged = await git(cwd, ['diff', '--cached', '--quiet'], { path, allowFail: true });
    if (staged.code === 0) return null;
    await git(cwd, ['commit', '--no-verify', '--quiet', ...message.flatMap((m) => ['-m', m])], { path });
    return (await git(cwd, ['rev-parse', 'HEAD'], { path })).stdout.trim();
  }

  /** Commits only an in-progress merge (conflict resolution), keeping the user's git identity. */
  async commitMerge(cwd: string, message: string[]): Promise<void> {
    await this.gitLink(cwd);
    const path = await this.deps.shellPath();
    await stageAll(cwd, path);
    await git(cwd, ['commit', '--no-verify', '--quiet', ...message.flatMap((m) => ['-m', m])], { path });
  }

  /**
   * Plain push of commit `sha`, the worktree's HEAD, to the PR branch: never forced, so it fails
   * safely if someone pushed meanwhile. Only `github.push` proposal executors call this; audit-logged.
   */
  async push(cwd: string, branch: string, sha: string, ctx: ExecCtx, action: Record<string, unknown>): Promise<void> {
    const { repos } = this.deps;
    const path = await this.deps.shellPath();
    const spec = `${sha}:refs/heads/${branch}`;
    const audit = {
      actor: ctx.actor,
      taskKind: 'github.push',
      integration: 'github',
      action: { ...action, sha, push: spec },
      proposalId: ctx.proposalId,
    };
    ctx.job.log(`git push origin ${spec} (never forced)`);
    try {
      await this.pinned(cwd, sha);
      await git(cwd, ['push', '--no-recurse-submodules', 'origin', spec], { path });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      repos.audit.record({ ...audit, result: 'error', detail: msg });
      throw new Error(
        /non-fast-forward|fetch first|rejected/.test(msg) ? `The branch changed on GitHub since this commit was prepared; run it again. (${msg})` : msg,
        { cause: e },
      );
    }
    repos.audit.record({ ...audit, result: 'ok' });
  }
}
