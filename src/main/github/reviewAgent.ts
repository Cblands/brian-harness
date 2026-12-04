import type { Account, GitHubSettings, UsageReport } from '@shared/types';
import type { ClaudeCliBackend } from '../backends/claude-cli';
import { WorktreeAgent } from '../code/worktreeAgent';
import type { Repos } from '../db/repos/index';
import type { JobHandle } from '../jobs/jobs';
import type { GhClient } from './client';
import { effortArg } from './jobLog';

/** Read-only tools for the review agent; Bash only for these git subcommands. */
export const REVIEW_AGENT_TOOLS = ['Read', 'Glob', 'Grep', 'Bash'];
export const REVIEW_AGENT_ALLOWED = [
  'Read',
  'Glob',
  'Grep',
  'Bash(git log:*)',
  'Bash(git show:*)',
  'Bash(git diff:*)',
  'Bash(git blame:*)',
  'Bash(git grep:*)',
  'Bash(git ls-files:*)',
  'Bash(git status:*)',
];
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
}

/** What an agent review needs besides its own deps: the database and gh (clones, default branches). */
export interface ReviewAgentHost {
  repos: Repos;
  gh: GhClient;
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
): Promise<{ ok: true; text: string; servedModel?: string } | { ok: false; error: string; retryable: boolean }> {
  const r = await new WorktreeAgent({ ...agent, repos: host.repos, gh: host.gh }).run(
    account,
    {
      cwd,
      prompt,
      model: modelId,
      system: `${persona}\n\n${REVIEW_AGENT_SYSTEM}`,
      tools: REVIEW_AGENT_TOOLS,
      allowedTools: REVIEW_AGENT_ALLOWED,
      effort: effortArg(settings.reviewEffort),
      writable: false,
      timeoutMs: REVIEW_AGENT_TIMEOUT_MS,
      label: 'review agent',
      progress: 'Agent reviewing',
    },
    job,
  );
  if (!r.ok) return r;
  if (!r.final) return { ok: false, error: 'The review agent finished without writing a review', retryable: false };
  return { ok: true, text: r.final, servedModel: r.servedModel };
}
