import type { ExecCtx } from '../autonomy/proposals';
import type { Repos } from '../db/repos/index';
import type { GhClient } from '../github/client';
import type { WorktreeAgent } from './worktreeAgent';

export const OPEN_PR_KIND = 'github.open_pr';

export interface OpenPrDeps {
  repos: Pick<Repos, 'audit'>;
  worktree: Pick<WorktreeAgent, 'pushNewBranch'>;
  gh: Pick<GhClient, 'createPr'>;
}

/**
 * The write behind `github.open_pr`: push the commit a proposal named to a new branch (never
 * forced, and only while the worktree still holds that commit), then open a draft pull request
 * with the title and description the proposal showed. Both steps are in the audit log; `origin`
 * says in each row what the pull request was prepared for. Only an executor of that kind calls this.
 */
export async function pushAndOpenDraftPr(
  deps: OpenPrDeps,
  o: { worktree: string; repo: string; branch: string; sha: string; base: string; title: string; body: string; origin: Record<string, unknown> },
  ctx: ExecCtx,
): Promise<string> {
  await deps.worktree.pushNewBranch(o.worktree, o.branch, o.sha, ctx, { taskKind: OPEN_PR_KIND, action: { ...o.origin, repo: o.repo } });
  const row = {
    actor: ctx.actor,
    taskKind: OPEN_PR_KIND,
    integration: 'github',
    proposalId: ctx.proposalId,
  };
  const action = { ...o.origin, repo: o.repo, branch: o.branch, sha: o.sha };
  let url: string;
  try {
    url = await deps.gh.createPr(o.repo, { base: o.base, head: o.branch, title: o.title, body: o.body, draft: true });
  } catch (e) {
    deps.repos.audit.record({ ...row, action, result: 'error', detail: e instanceof Error ? e.message : String(e) });
    throw e;
  }
  deps.repos.audit.record({ ...row, action: { ...action, url }, result: 'ok' });
  ctx.job.log(`Opened ${url}`);
  return url;
}
