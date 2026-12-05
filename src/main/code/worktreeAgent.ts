import { execFile } from 'node:child_process';
import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { Account, StreamEvent, UsageReport } from '@shared/types';
import { UNTRUSTED_RULE } from '@shared/untrusted';
import type { ClaudeCliBackend } from '../backends/claude-cli';
import type { CodexCliBackend } from '../backends/codex-cli';
import type { McpLaunch } from '../backends/types';
import type { Repos } from '../db/repos/index';
import { git } from '../platform/git';
import type { ExecCtx } from '../autonomy/proposals';
import { JobCancelled, type JobHandle } from '../jobs/jobs';
import { cliBaseEnv, withoutCredentials } from '../platform/shellEnv';
import { ensureRepoClone } from '../github/workspace';
import { toolSummary } from '../github/jobLog';
import type { GhClient } from '../github/client';
import { scopeAgentPermissions } from './agentPermissions';

export interface WorktreeAgentDeps {
  repos: Repos;
  gh: Pick<GhClient, 'cloneRepo'>;
  userDataDir: string;
  shellPath(): Promise<string>;
  claude: Pick<ClaudeCliBackend, 'agent'>;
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
  /** Claude Code permission rules passed as --allowedTools (no spaces inside paths). */
  allowedTools: string[];
  /** Claude Code tools offered at all (default: file edit tools plus Bash). */
  tools?: string[];
  /** Extra Claude Code allow rules that may contain spaces (passed in --settings). */
  settingsAllow?: string[];
  /** Folders besides `cwd` the agent may read (and, with Edit/Write, change): other repos' checkouts. */
  addDirs?: string[];
  /** Claude Code: Brian's MCP server with the tools this run may call (Codex runs ignore it). */
  mcp?: McpLaunch | null;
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
      await git(cwd, ['push', 'origin', spec], { path });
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
  }

  /**
   * What a Codex run reads besides its working folder: the added folders, and for each worktree the
   * clone it belongs to, because git in a worktree reads the clone's `.git` folder.
   */
  private async codexReadDirs(opts: Pick<AgentRunOptions, 'cwd' | 'addDirs'>): Promise<string[]> {
    const path = await this.deps.shellPath();
    const dirs = new Set(opts.addDirs ?? []);
    for (const dir of [opts.cwd, ...(opts.addDirs ?? [])]) {
      const r = await git(dir, ['rev-parse', '--path-format=absolute', '--git-common-dir'], { path, allowFail: true }).catch(() => null);
      const gitDir = r?.code === 0 ? r.stdout.trim() : '';
      if (gitDir && !gitDir.startsWith(`${dir}/`)) dirs.add(gitDir);
    }
    return [...dirs];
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
    const scope = scopeAgentPermissions({
      allowedTools: opts.allowedTools,
      dirs: [opts.cwd, ...(opts.addDirs ?? [])],
      dataDir: this.deps.userDataDir,
      extraAllow: opts.settingsAllow,
    });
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
              ...(opts.mcp ? { mcp: opts.mcp } : {}),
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
    }
    flush();
    job.log(`Agent finished after ${tools} tool call${tools === 1 ? '' : 's'}`);
    return { ok: true, text, final: final.trim(), servedModel: served, toolCalls: tools, toolUses, costUsd };
  }

  /**
   * Runs a repo command (test, lint, setup) in the worktree through the login shell's PATH.
   * Output is capped (the tail is kept: that's where test runners put failures).
   */
  async runCommand(
    cwd: string,
    command: string,
    opts: { timeoutMs: number; signal?: AbortSignal; maxChars?: number },
  ): Promise<{ code: number; output: string; timedOut: boolean }> {
    const path = await this.deps.shellPath();
    const max = opts.maxChars ?? 30_000;
    return new Promise((resolve) => {
      const child = execFile(
        '/bin/sh',
        ['-c', command],
        { cwd, env: { ...withoutCredentials(cliBaseEnv(path)), CI: '1' }, timeout: opts.timeoutMs, maxBuffer: 64 * 1024 * 1024, signal: opts.signal },
        (err, stdout, stderr) => {
          const all = `${stdout}${stderr ? `\n${stderr}` : ''}`.trim();
          const output = all.length > max ? `… (${all.length - max} earlier characters)\n${all.slice(-max)}` : all;
          const e = err as (NodeJS.ErrnoException & { code?: unknown; killed?: boolean }) | null;
          const code = !e ? 0 : typeof e.code === 'number' ? e.code : 1;
          resolve({ code, output, timedOut: !!e?.killed && !opts.signal?.aborted });
        },
      );
      child.stdin?.end();
    });
  }

  /** Paths with uncommitted changes in the worktree (tracked and untracked). */
  async changedFiles(cwd: string): Promise<string[]> {
    const path = await this.deps.shellPath();
    const out = (await git(cwd, ['status', '--porcelain', '--untracked-files=all'], { path })).stdout;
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
    const path = await this.deps.shellPath();
    await git(cwd, ['add', '-A'], { path });
    const staged = await git(cwd, ['diff', '--cached', '--quiet'], { path, allowFail: true });
    if (staged.code === 0) return null;
    await git(cwd, ['commit', '--no-verify', ...message.flatMap((m) => ['-m', m])], { path });
    return (await git(cwd, ['rev-parse', 'HEAD'], { path })).stdout.trim();
  }

  /** Commits only an in-progress merge (conflict resolution), keeping the user's git identity. */
  async commitMerge(cwd: string, message: string[]): Promise<void> {
    const path = await this.deps.shellPath();
    await git(cwd, ['add', '-A'], { path });
    await git(cwd, ['commit', '--no-verify', ...message.flatMap((m) => ['-m', m])], { path });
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
      await git(cwd, ['push', 'origin', spec], { path });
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
