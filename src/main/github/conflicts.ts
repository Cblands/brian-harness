import { readFile } from 'node:fs/promises';
import { oneLine } from '@shared/untrusted';
import { join } from 'node:path';
import type { Account, ConflictResolution, PrRow, UsageReport } from '@shared/types';
import type { ClaudeCliBackend } from '../backends/claude-cli';
import type { Notifier } from '../chat/orchestrator';
import type { Repos } from '../db/repos/index';
import { git, hasConflictMarkers } from '../platform/git';
import type { Tracker } from '../metrics/metrics';
import type { JobHandle, Jobs } from '../jobs/jobs';
import type { GhClient } from './client';
import { readGitHubSettings } from './monitor';
import type { ExecCtx } from '../autonomy/proposals';
import { effortArg } from './jobLog';
import { startPrJob } from './prJob';
import { EDIT_TOOLS, WorktreeAgent, type AgentToolSession } from '../code/worktreeAgent';
import { PIPELINE_TOOLS } from '../pipeline/tools';

const DEFAULT_MODEL = 'claude-sonnet-5';
const AGENT_TIMEOUT_MS = 20 * 60_000;
const MAX_REMERGE_CHARS = 60_000;

/** Git for the conflict agent: Brian's tools, each one git command with fixed options. The agent has no shell. */
export const CONFLICT_GIT_TOOLS = [PIPELINE_TOOLS.changes, PIPELINE_TOOLS.log, PIPELINE_TOOLS.show, PIPELINE_TOOLS.blame];

const AGENT_SYSTEM = [
  'You are resolving git merge conflicts in a worktree. The base branch has been merged into the PR branch and some files have conflict markers.',
  'For each conflicted file: understand what each side intended (read the surrounding code, the PR branch changes, and the base branch changes), then edit the file so both intents are preserved and the code is correct.',
  'Remove every conflict marker. Do not make unrelated changes, do not reformat, do not add features, do not commit, do not run builds or installs.',
  'If a conflict cannot be resolved safely, resolve it as conservatively as possible and say so clearly in your summary.',
  'There is no shell. Read and edit the files with your file tools. For git use `repo_changes` (the files still in conflict; with a path, that file against the PR branch), `repo_log`, `repo_show` and `repo_blame` (the PR branch’s history).',
].join('\n');

export function conflictPrompt(pr: Pick<PrRow, 'repo' | 'number' | 'title'>, baseRef: string, headRef: string, files: string[]): string {
  return [
    `Resolve the merge conflicts from merging \`${oneLine(baseRef, 200)}\` into \`${oneLine(headRef, 200)}\` for ${pr.repo}#${pr.number} (“${oneLine(pr.title)}”).`,
    '',
    'Conflicted files:',
    ...files.map((f) => `- ${oneLine(f, 500)}`),
    '',
    'When done, reply in Markdown:',
    '## Summary',
    'One or two sentences: what conflicted and how you resolved it overall.',
    '## Files',
    'One short subsection per file: what each side changed and what you kept.',
    '## Risks',
    'Anything the author should double-check before pushing (or "None").',
  ].join('\n');
}

/** An error after which the worktree is worth inspecting, so it is not removed. */
class KeepWorktree extends Error {}

export interface ConflictChoice {
  accountId: string | null;
  modelId: string | null;
}

/**
 * Resolves a PR's merge conflicts with a coding agent in a throwaway worktree: merges the
 * base branch into the PR branch locally, has Claude Code fix the conflicted files, checks no
 * markers remain, commits the merge, and writes a report. Nothing reaches GitHub until the
 * user pushes (write mode, confirmed, audit-logged; a plain push, never forced).
 */
export class ConflictResolver {
  private readonly agent: WorktreeAgent;

  constructor(
    private readonly deps: {
      repos: Repos;
      gh: GhClient;
      claude: Pick<ClaudeCliBackend, 'agent'>;
      agentTools?: AgentToolSession;
      userDataDir: string;
      shellPath(): Promise<string>;
      notifier: Notifier;
      tracker: Pick<Tracker, 'track'>;
      jobs: Jobs;
      recordUsage(account: Account, modelId: string | null, servedModel: string | undefined, usage: UsageReport): void;
      onChanged(): void;
      /** Re-polls GitHub after a push so badges update. */
      afterPush?(prId: string): Promise<void>;
    },
  ) {
    this.agent = new WorktreeAgent(deps);
  }

  /** Picks a Claude subscription account: the chosen one, else the first enabled, un-cooled one. */
  private pickAccount(accountId: string | null): Account {
    const accounts = this.deps.repos.accounts.list().filter((a) => a.kind === 'cli' && a.family === 'anthropic' && a.enabled && a.providerEnabled);
    const chosen = accountId ? accounts.find((a) => a.id === accountId) : accounts.find((a) => !a.cooldownUntil || a.cooldownUntil < Date.now());
    if (!chosen) {
      throw new Error(
        accountId
          ? 'Conflict resolution needs a Claude subscription account (it runs Claude Code with file tools)'
          : 'Add a Claude subscription account to resolve conflicts',
      );
    }
    return chosen;
  }

  start(prId: string, choice: ConflictChoice): { run: ConflictResolution; done: Promise<ConflictResolution> } {
    const { repos } = this.deps;
    const pr = repos.prs.get(prId);
    if (!pr) throw new Error('Unknown PR');
    if (!pr.isMine) throw new Error('Conflict resolution is for your own PRs');
    if (!pr.headRef || !pr.baseRef) throw new Error('PR branches unknown; refresh and try again');
    if (repos.conflicts.latestForPr(prId)?.status === 'running') throw new Error('Already resolving conflicts for this PR');
    const account = this.pickAccount(choice.accountId);
    const modelId = choice.modelId ?? DEFAULT_MODEL;
    const run = repos.conflicts.create({ prId, headRef: pr.headRef, baseRef: pr.baseRef, headSha: pr.headSha, accountId: account.id, modelId });
    const done = startPrJob(this.deps, pr, {
      id: run.id,
      kind: 'conflict_resolution',
      title: 'Resolve conflicts',
      target: { view: 'conflictResolution', id: run.id },
      args: { prId, accountId: choice.accountId, modelId: choice.modelId },
      accountId: account.id,
      modelId,
      run: (job) => this.run(pr, run, account, modelId, job),
      failed: async (e) => {
        const cur = repos.conflicts.get(run.id);
        // Keep the worktree only when there is something to inspect (markers left behind).
        if (cur && !(e instanceof KeepWorktree)) await this.removeWorktree(cur).catch(() => {});
        return repos.conflicts.update(run.id, {
          status: 'error',
          errorText: e instanceof Error ? e.message : String(e),
          progress: null,
          ...(e instanceof KeepWorktree ? {} : { worktreePath: null }),
        });
      },
    });
    return { run, done };
  }

  private progress(job: JobHandle, text: string): void {
    job.check();
    this.deps.repos.conflicts.update(job.id, { progress: text });
    job.progress(text);
    this.deps.onChanged();
  }

  private async run(pr: PrRow, run: ConflictResolution, account: Account, modelId: string, job: JobHandle): Promise<ConflictResolution> {
    const { repos } = this.deps;
    await job.ready;
    job.log(`Account ${account.label} · ${modelId}`);
    const path = await this.deps.shellPath();
    const { repoPath, worktree: wt } = await this.agent.branchWorktree(
      { repo: pr.repo, number: pr.number, headRef: run.headRef, baseRef: run.baseRef },
      run.id.slice(-6),
      (text) => this.progress(job, text),
    );
    job.log(`Repository: ${repoPath}`);
    repos.conflicts.update(run.id, { repoPath, worktreePath: wt });
    job.log(`Worktree: ${wt} (at origin/${run.headRef})`);

    this.progress(job, `Merging ${run.baseRef} into ${run.headRef}`);
    const merge = await git(wt, ['merge', '--no-ff', '--no-commit', `origin/${run.baseRef}`], { path, allowFail: true });
    const conflicted = (await git(wt, ['diff', '--name-only', '--diff-filter=U', '--ignore-submodules=all'], { path })).stdout.split('\n').filter(Boolean);
    repos.conflicts.update(run.id, { files: conflicted });
    job.log(
      conflicted.length ? `Conflicted files: ${conflicted.join(', ')}` : `git merge exited ${merge.code} with no conflicted files`,
      conflicted.length ? 'info' : 'warn',
    );

    let summary: string;
    if (!conflicted.length) {
      if (merge.code !== 0) throw new Error(`Merge failed without conflicts: ${(merge.stderr || merge.stdout).trim().slice(0, 300)}`);
      summary = `## Summary\nMerging \`${run.baseRef}\` into \`${run.headRef}\` produced no conflicts locally. GitHub may not have recomputed mergeability yet, or the base branch has moved. Pushing updates the branch with the base branch merged in.`;
    } else {
      this.progress(job, `Agent resolving ${conflicted.length} file${conflicted.length === 1 ? '' : 's'}`);
      summary = await this.runAgent(pr, run, account, modelId, wt, conflicted, job);
      job.check();
      const left: string[] = [];
      for (const f of conflicted) {
        const text = await readFile(join(wt, f), 'utf8').catch(() => '');
        if (hasConflictMarkers(text)) left.push(f);
      }
      job.log(left.length ? `Conflict markers remain in: ${left.join(', ')}` : 'Checked: no conflict markers remain', left.length ? 'error' : 'info');
      if (left.length) throw new KeepWorktree(`The agent left conflict markers in: ${left.join(', ')}. The worktree is kept at ${wt} for inspection.`);
    }

    this.progress(job, 'Committing the merge locally');
    await this.agent.commitMerge(wt, [
      `Merge ${run.baseRef} into ${run.headRef}`,
      conflicted.length ? `Conflicts resolved with Brian (${modelId}) in: ${conflicted.join(', ')}` : 'No conflicts.',
    ]);
    const remerge = conflicted.length ? (await git(wt, ['show', '--remerge-diff', '--format=', 'HEAD'], { path, allowFail: true })).stdout : '';
    const diffSection = remerge.trim()
      ? `\n\n## How the conflicts were resolved\nThe merge commit compared with an automatic merge (\`git show --remerge-diff\`):\n\n\`\`\`diff\n${remerge.slice(0, MAX_REMERGE_CHARS).trimEnd()}\n\`\`\`${remerge.length > MAX_REMERGE_CHARS ? '\n\n(Truncated.)' : ''}`
      : '';
    const note = repos.brainNotes.create({
      kind: 'conflict_resolution',
      title: `Conflicts in ${pr.repo}#${pr.number}: ${pr.title}`,
      body: `${summary.trim()}${diffSection}`,
      sourceRef: pr.url,
    });
    const status = conflicted.length ? 'ready' : 'clean';
    const done = repos.conflicts.update(run.id, { status, noteId: note.id, progress: null });
    this.deps.notifier.notify({
      sourceKind: 'pr_conflicts_resolved',
      sourceId: run.id,
      dedupeKey: `pr_conflicts_resolved:${run.id}`,
      title: `${conflicted.length ? 'Conflicts resolved' : 'Branch merged cleanly'} (not pushed): ${pr.repo}#${pr.number}`,
      body: conflicted.length ? `${conflicted.length} file(s): ${conflicted.slice(0, 3).join(', ')}${conflicted.length > 3 ? '…' : ''}` : pr.title,
      target: { view: 'conflictResolution', id: run.id },
    });
    this.deps.tracker.track('pr_conflicts_resolved', { refKind: 'pr', refId: pr.id, accountId: account.id, modelId, meta: { files: conflicted.length } });
    return done;
  }

  private async runAgent(pr: PrRow, run: ConflictResolution, account: Account, modelId: string, cwd: string, files: string[], job: JobHandle): Promise<string> {
    const r = await this.agent.run(
      account,
      {
        cwd,
        prompt: conflictPrompt(pr, run.baseRef, run.headRef, files),
        model: modelId,
        system: AGENT_SYSTEM,
        tools: EDIT_TOOLS,
        repoTools: { names: CONFLICT_GIT_TOOLS, base: null },
        effort: effortArg(readGitHubSettings(this.deps.repos).reviewEffort),
        writable: true,
        timeoutMs: AGENT_TIMEOUT_MS,
        label: 'agent',
      },
      job,
    );
    if (!r.ok) throw new Error(r.error);
    // The CLI streams text across several assistant turns (tool use in between); the summary
    // is the Markdown from "## Summary" on.
    const i = r.text.lastIndexOf('## Summary');
    return (i >= 0 ? r.text.slice(i) : r.text).trim() || '## Summary\nThe agent resolved the conflicts but did not write a summary.';
  }

  /** Checks a push request (throws a clear error). */
  validatePush(id: string): ConflictResolution {
    const r = this.deps.repos.conflicts.get(id);
    if (!r || (r.status !== 'ready' && r.status !== 'clean') || !r.worktreePath) throw new Error('Nothing to push');
    return r;
  }

  /** The local merge commit a push proposal is for. */
  async commitToPush(id: string): Promise<string> {
    return this.agent.headOf(this.validatePush(id).worktreePath!);
  }

  /**
   * Pushes the local merge commit `sha` to the PR branch. Plain push: fails (safely) if the branch
   * moved. Only the github.push executor calls this; audit-logged with the proposal id.
   */
  async push(id: string, sha: string, ctx: ExecCtx): Promise<{ branch: string }> {
    const { repos } = this.deps;
    const r = this.validatePush(id);
    await this.agent.push(r.worktreePath!, r.headRef, sha, ctx, { prId: r.prId, conflictId: r.id, files: r.files });
    await this.removeWorktree(r);
    repos.conflicts.update(id, { status: 'pushed', pushedAt: Date.now(), worktreePath: null });
    // The branch now contains the base: GitHub recomputes mergeability, so stop showing
    // "conflicts" right away; the background poll brings the real state.
    repos.prs.setLocalMergeState(r.prId, 'UNKNOWN', 'UNKNOWN', Date.now());
    this.deps.onChanged();
    void this.deps.afterPush?.(r.prId).catch(() => {});
    return { branch: r.headRef };
  }

  async discard(id: string): Promise<ConflictResolution> {
    const r = this.deps.repos.conflicts.get(id);
    if (!r) throw new Error('Unknown conflict resolution');
    if (r.status === 'running') {
      // The run's error path removes the worktree and records the stop.
      this.deps.jobs.cancel(id);
      return r;
    }
    await this.removeWorktree(r);
    const done = this.deps.repos.conflicts.update(id, { status: r.status === 'pushed' ? 'pushed' : 'discarded', worktreePath: null, progress: null });
    this.deps.onChanged();
    return done;
  }

  /** At startup: runs interrupted by a quit are marked failed and their worktrees removed. */
  async recoverInterrupted(): Promise<void> {
    for (const r of this.deps.repos.conflicts.interrupted()) {
      await this.removeWorktree(r).catch(() => {});
      this.deps.repos.conflicts.update(r.id, { status: 'error', errorText: 'Interrupted (app quit)', worktreePath: null, progress: null });
    }
  }

  private removeWorktree(r: ConflictResolution): Promise<void> {
    return this.agent.remove(r.repoPath, r.worktreePath);
  }
}
