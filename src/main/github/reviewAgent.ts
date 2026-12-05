import { join } from 'node:path';
import type { Account, GitHubSettings, PrRow, UsageReport } from '@shared/types';
import type { ClaudeCliBackend } from '../backends/claude-cli';
import { WorktreeAgent, type AgentToolSession } from '../code/worktreeAgent';
import type { Repos } from '../db/repos/index';
import type { JobHandle } from '../jobs/jobs';
import type { GhClient, GhPrDetails } from './client';
import { effortArg } from './jobLog';
import { PIPELINE_TOOLS } from '../pipeline/tools';
import { readJsonSetting } from '../lib/jsonSetting';
import { readGitHubSettings, subscribedAuthors } from './monitor';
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
  /** Opens Brian's git tools for one Claude Code run, bound to its checkout. */
  agentTools: AgentToolSession;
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

/**
 * Whether a pull request comes from the user's side: their own, one whose branch is in the repository
 * itself (its author can push there), or one by someone whose pull requests they follow (teammates,
 * starred people, team members). A pull request from a fork by anyone else is from outside.
 */
export function byTeam(repos: Repos, pr: Pick<PrRow, 'isMine' | 'authorLogin'>, details: Pick<GhPrDetails, 'isCrossRepository'>): boolean {
  if (pr.isMine || details.isCrossRepository === false) return true;
  const author = pr.authorLogin?.toLowerCase();
  if (!author) return false;
  const cache = readJsonSetting<{ members?: Record<string, string[]> }>(repos.settings, 'github_team_members', {});
  const known = subscribedAuthors(readGitHubSettings(repos), { members: cache.members ?? {}, fetchedAt: null, error: null });
  return known.some((l) => l.toLowerCase() === author);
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
    byTeam: byTeam(repos, pr, details),
    prRepo: pr.repo,
    fixed: repos.codeRepos.bySlug(pr.repo)?.related ?? [],
    candidates: repos.codeRepos.list().map((r) => r.slug),
    title: details.title,
    body: details.body,
    diff,
  });
  if (!picks.length) {
    job.log(
      `Related repos: none listed for this repo${byTeam(repos, pr, details) ? ' and none named in the PR' : '; the PR is from outside your team, so the repos it names are not read'}`,
    );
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
  const r = await new WorktreeAgent({ ...agent, repos: host.repos, gh: host.gh }).run(
    account,
    {
      cwd,
      prompt,
      model: modelId,
      system: `${persona}\n\n${REVIEW_AGENT_SYSTEM}`,
      tools: REVIEW_AGENT_TOOLS,
      // Codex runs git in its own sandbox, which reads the checkout only; Claude Code gets Brian's git tools and no shell.
      repoTools: { names: REVIEW_GIT_TOOLS, base },
      effort: effortArg(settings.reviewEffort),
      writable: false,
      ...(addDirs.length ? { addDirs } : {}),
      timeoutMs: REVIEW_AGENT_TIMEOUT_MS,
      label: 'review agent',
      progress: 'Agent reviewing',
    },
    job,
  );
  if (!r.ok) return r;
  if (!r.final) return { ok: false, error: 'The review agent finished without writing a review', retryable: false };
  return { ok: true, text: r.final, servedModel: r.servedModel, toolUses: r.toolUses };
}
