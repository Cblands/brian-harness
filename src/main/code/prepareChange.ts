import type { Account } from '@shared/types';
import type { Repos } from '../db/repos/index';
import type { GhClient } from '../github/client';
import type { JobHandle } from '../jobs/jobs';
import { codingAgentTools } from '../pipeline/tools';
import { agentVia, CODE_RUN_OFF, EDIT_TOOLS, type AgentVia, type WorktreeAgent } from './worktreeAgent';

const AGENT_TIMEOUT_MS = 30 * 60_000;
const COMMAND_TIMEOUT_MS = 15 * 60_000;

export interface PrepareChangeDeps {
  repos: Pick<Repos, 'codeRepos'>;
  worktree: Pick<WorktreeAgent, 'run' | 'detachedWorktree' | 'remove' | 'runCommand' | 'canRunCode' | 'showHead' | 'changedFiles' | 'commitAll'>;
  gh: Pick<GhClient, 'defaultBranch'>;
}

/** The repository's commands as the agent may run them, and how it reaches them. */
export interface ChangeCommands {
  testCommand: string | null;
  lintCommand: string | null;
  /** Brian's tools (Claude Code, which has no shell), or the agent's own sandboxed shell (Codex). */
  via: AgentVia;
}

export interface ChangeRequest {
  repo: string;
  /** Where the worktree is made. The caller chooses it, and owns the worktree once a commit is in it. */
  dest: string;
  account: Account;
  modelId: string | null;
  system: string;
  prompt(commands: ChangeCommands): string;
  /** The paragraphs of the commit message; the first is its subject. */
  commit: string[];
  /** What the agent run is called in the job's log, and what the job shows while it runs. */
  label: string;
  progress: string;
  /** Called with what the agent run cost as soon as it ends, whether or not it succeeded. */
  onCost(usd: number): void;
}

/**
 * How preparing a change ended. Only `committed` leaves a worktree behind, holding the one commit:
 * the caller pushes it or removes it. Everything else has been cleaned up.
 */
export type ChangeResult =
  /** The repository has commands and Brian may not run them, so nothing was started. */
  | { status: 'refused'; error: string }
  | { status: 'no_change'; final: string }
  /** The tests fail with the change. Nothing was committed. */
  | { status: 'tests_failed'; exit: number; checks: string }
  | {
      status: 'committed';
      sha: string;
      /** The branch the worktree was made from, which a pull request would go into. */
      base: string;
      worktree: string;
      repoPath: string;
      /** The agent's own account of what it did. */
      final: string;
      /** Markdown sections for the lint and test runs, each starting with a blank line. */
      checks: string;
      /** `git show --stat` of the commit. */
      stat: string;
      changed: string[];
    };

/**
 * One change to one repository, ready to be pushed: a worktree of the default branch as pushed,
 * the setup command (the only step with the network), a coding agent with file tools and Brian's
 * test and lint tools, then lint, the tests and a commit as the user. A failing test never becomes
 * a commit. Nothing here reaches GitHub.
 *
 * Throws when the setup command or the agent run fails, when nothing could be committed, and when
 * the job is stopped.
 */
export async function prepareChange(deps: PrepareChangeDeps, o: ChangeRequest, job: JobHandle): Promise<ChangeResult> {
  const { repos, worktree } = deps;
  const code = repos.codeRepos.bySlug(o.repo);
  // A repository with commands is not changed while Brian may not run them: the change would go out untested.
  if ((code?.setupCommand || code?.testCommand || code?.lintCommand) && !worktree.canRunCode()) return { status: 'refused', error: CODE_RUN_OFF };
  const commands = { testCommand: code?.testCommand ?? null, lintCommand: code?.lintCommand ?? null };
  const base = code?.defaultBranch ?? (await deps.gh.defaultBranch(o.repo).catch(() => null)) ?? 'main';
  const wt = await worktree.detachedWorktree(o.repo, base, o.dest, (t) => job.progress(t));
  let keep = false;
  try {
    if (code?.setupCommand) {
      job.progress(`Setup: ${code.setupCommand}`);
      // Setup downloads dependencies, so it alone has the network; the checkout is still the default branch as pushed.
      const s = await worktree.runCommand(wt.worktree, code.setupCommand, { timeoutMs: COMMAND_TIMEOUT_MS, signal: job.signal, network: true });
      if (s.code !== 0) throw new Error(`The setup command failed (exit ${s.code}): ${s.output.slice(-1500)}`);
    }
    const r = await worktree.run(
      o.account,
      {
        cwd: wt.worktree,
        prompt: o.prompt({ ...commands, via: agentVia(o.account) }),
        model: o.modelId,
        system: o.system,
        tools: EDIT_TOOLS,
        repoTools: { names: codingAgentTools(commands), base: null, ...commands },
        effort: 'high',
        writable: true,
        timeoutMs: AGENT_TIMEOUT_MS,
        label: o.label,
        progress: o.progress,
      },
      job,
    );
    o.onCost(r.costUsd);
    if (!r.ok) throw new Error(r.error);
    const changed = await worktree.changedFiles(wt.worktree);
    if (!changed.length) return { status: 'no_change', final: r.final };
    let checks = '';
    if (code?.lintCommand) {
      const l = await worktree.runCommand(wt.worktree, code.lintCommand, { timeoutMs: COMMAND_TIMEOUT_MS, signal: job.signal });
      checks += `\n\n## Lint (\`${code.lintCommand}\`): exit ${l.code}\n\`\`\`\n${l.output.slice(-3000)}\n\`\`\``;
    }
    if (code?.testCommand) {
      job.progress(`Tests: ${code.testCommand}`);
      const t = await worktree.runCommand(wt.worktree, code.testCommand, { timeoutMs: COMMAND_TIMEOUT_MS, signal: job.signal });
      job.check();
      checks += `\n\n## Tests (\`${code.testCommand}\`): ${t.code ? `failed (exit ${t.code})` : 'passed'}\n\`\`\`\n${t.output.slice(-5000)}\n\`\`\``;
      if (t.code !== 0) return { status: 'tests_failed', exit: t.code, checks };
    } else checks += '\n\nNo test command is configured for this repo (Settings › Repos), so nothing was run.';
    const sha = await worktree.commitAll(wt.worktree, o.commit);
    if (!sha) throw new Error('Nothing was committed, so there is no PR to open');
    const stat = await worktree.showHead(wt.worktree, 'stat');
    keep = true;
    return { status: 'committed', sha, base, worktree: wt.worktree, repoPath: wt.repoPath, final: r.final, checks, stat, changed };
  } finally {
    if (!keep) await worktree.remove(wt.repoPath, wt.worktree).catch(() => {});
  }
}
