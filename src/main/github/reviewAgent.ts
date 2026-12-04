import { join } from 'node:path';
import type { Account, GitHubSettings, PrRow, UsageReport } from '@shared/types';
import type { ClaudeCliBackend } from '../backends/claude-cli';
import type { McpLaunch } from '../backends/types';
import { agentKind, WorktreeAgent } from '../code/worktreeAgent';
import type { Repos } from '../db/repos/index';
import type { JobHandle } from '../jobs/jobs';
import type { GhClient, GhPrDetails } from './client';
import { effortArg } from './jobLog';
import { PIPELINE_TOOLS } from '../pipeline/tools';
import { pickRelated, type RelatedPick } from './related';

/**
 * Claude Code's tools for the review agent: reading and searching files, and no shell. A rule such
 * as `Bash(git log:*)` matches any arguments, and git's arguments can write files (`--output`) or
 * start a program (`--open-files-in-pager`), so "read-only git in a shell" is not read-only.
 */
export const REVIEW_AGENT_TOOLS = ['Read', 'Glob', 'Grep'];
/** Git for the review agent: Brian's own tools, each one git command with fixed options. */
export const REVIEW_GIT_TOOLS = [PIPELINE_TOOLS.diff, PIPELINE_TOOLS.log, PIPELINE_TOOLS.show, PIPELINE_TOOLS.blame];
const REVIEW_AGENT_TIMEOUT_MS = 30 * 60_000;

const REVIEW_AGENT_SYSTEM = [
  'You are reviewing a pull request in a read-only checkout of its head commit. Investigate with the read-only tools you have, then write the review exactly in the format the user message asks for, ending with the brian-review block.',
  'Never modify files, never run builds, tests, installs or network commands. Your final message must be the complete review and nothing else.',
].join('\n');

export interface ReviewAgentDeps {
  claude: Pick<ClaudeCliBackend, 'agent'>;
  userDataDir: string;
  shellPath(): Promise<string>;
  recordUsage(account: Account, modelId: string | null, servedModel: string | undefined, usage: UsageReport): number | void;
  /** Brian's git tools for one Claude Code run, bound to its checkout; close() ends the session. */
  gitTools(checkout: { cwd: string; base: string | null }, tools: string[]): Promise<{ launch: McpLaunch; close(): void }>;
}

/** What an agent review needs besides its own deps: the database and gh (clones, default branches). */
export interface ReviewAgentHost {
  repos: Repos;
  gh: GhClient;
}

export interface RelatedCheckout {
  slug: string;
  dir: string;
  repoPath: string;
  branch: string;
  head: string;
  why: RelatedPick['why'];
}

/** Read-only checkouts of the related repos' default branches; one that fails is skipped (logged). */
export async function relatedCheckouts(
  host: ReviewAgentHost,
  pr: PrRow,
  details: GhPrDetails,
  diff: string,
  tag: string,
  job: JobHandle,
  agent: ReviewAgentDeps,
): Promise<RelatedCheckout[]> {
  const { repos } = host;
  const picks = pickRelated({
    prRepo: pr.repo,
    fixed: repos.codeRepos.bySlug(pr.repo)?.related ?? [],
    candidates: repos.codeRepos.list().map((r) => r.slug),
    title: details.title,
    body: details.body,
    diff,
  });
  if (!picks.length) {
    job.log('Related repos: none listed for this repo and none named in the PR');
    return [];
  }
  const wa = new WorktreeAgent({ ...agent, repos, gh: host.gh });
  const out: RelatedCheckout[] = [];
  for (const p of picks) {
    job.check();
    try {
      const branch = repos.codeRepos.bySlug(p.slug)?.defaultBranch ?? (await host.gh.defaultBranch(p.slug)) ?? 'main';
      const dest = join(agent.userDataDir, 'worktrees', `${p.slug.replace('/', '__')}-related-${tag}`);
      job.progress(`Checking out ${p.slug} (related)`);
      const wt = await wa.detachedWorktree(p.slug, branch, dest, (t) => job.progress(t));
      out.push({ slug: p.slug, dir: wt.worktree, repoPath: wt.repoPath, branch, head: wt.head, why: p.why });
    } catch (e) {
      job.log(`Related repo ${p.slug} skipped: ${e instanceof Error ? e.message : String(e)}`, 'warn');
    }
  }
  job.log(`Related repos: ${out.map((c) => `${c.slug} (${c.why === 'listed' ? 'listed' : 'named in the PR'})`).join(', ') || 'none could be checked out'}`);
  return out;
}

/** One Claude Code run; the review is the text after its last tool call. */
export async function reviewAgentTurn(
  host: ReviewAgentHost,
  account: Account,
  modelId: string | null,
  cwd: string,
  prompt: string,
  persona: string,
  settings: GitHubSettings,
  job: JobHandle,
  agent: ReviewAgentDeps,
  /** What the PR's changes are measured from (repo_diff needs it). */
  base: string | null,
  addDirs: string[] = [],
): Promise<{ ok: true; text: string; servedModel?: string; toolUses: { name: string; input: unknown }[] } | { ok: false; error: string; retryable: boolean }> {
  // Codex runs git in its own sandbox, which reads the checkout only; Claude Code gets Brian's git tools and no shell.
  const git = agentKind(account) === 'claude' ? await agent.gitTools({ cwd, base }, REVIEW_GIT_TOOLS) : null;
  let r;
  try {
    r = await new WorktreeAgent({ ...agent, repos: host.repos, gh: host.gh }).run(
      account,
      {
        cwd,
        prompt,
        model: modelId,
        system: `${persona}\n\n${REVIEW_AGENT_SYSTEM}`,
        tools: REVIEW_AGENT_TOOLS,
        allowedTools: REVIEW_AGENT_TOOLS,
        effort: effortArg(settings.reviewEffort),
        writable: false,
        ...(addDirs.length ? { addDirs } : {}),
        ...(git ? { mcp: git.launch } : {}),
        timeoutMs: REVIEW_AGENT_TIMEOUT_MS,
        label: 'review agent',
        progress: 'Agent reviewing',
      },
      job,
    );
  } finally {
    git?.close();
  }
  if (!r.ok) return r;
  if (!r.final) return { ok: false, error: 'The review agent finished without writing a review', retryable: false };
  return { ok: true, text: r.final, servedModel: r.servedModel, toolUses: r.toolUses };
}
