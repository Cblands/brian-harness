import { z } from 'zod';
import type { ActionProposal, NavTarget } from '@shared/types';
import type { ExecCtx, Proposals } from '../autonomy/proposals';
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

/** What every `github.open_pr` action carries besides where it came from. The proposal shows all of it and the executor sends it as it is. */
export const pullRequestFields = {
  repo: z.string().min(1),
  sha: z.string().regex(/^([0-9a-f]{40}|[0-9a-f]{64})$/),
  branch: z.string().min(1),
  base: z.string().min(1),
  title: z.string().min(1).max(300),
  body: z.string().max(100_000),
};

/**
 * One feature that prepares pull requests. Its actions are told apart from another feature's by
 * the field that names its own record (`fixId` for an on-call fix, `workId` for issue work).
 */
export interface OpenPrOrigin<A> {
  key: string;
  schema: z.ZodType<A>;
  target(action: A): NavTarget | null;
  run(action: A, ctx: ExecCtx): Promise<{ url: string }>;
  describe(action: A, url: string | null): string;
  /** Tells its own page how the write ended, in place of the Inbox's report and failure rows. */
  report(p: ActionProposal, outcome: { error: string | null; text: string }): void;
}

// A task kind has one executor, and more than one feature opens pull requests. Each registers its
// origin with the queue it was given; the executor of that queue is rebuilt over all of them.
const ORIGINS = new WeakMap<object, OpenPrOrigin<unknown>[]>();

export function registerOpenPrOrigin<A>(proposals: Pick<Proposals, 'register'>, origin: OpenPrOrigin<A>): void {
  const origins = [...(ORIGINS.get(proposals) ?? []).filter((o) => o.key !== origin.key), origin as OpenPrOrigin<unknown>];
  ORIGINS.set(proposals, origins);
  const of = (action: unknown): OpenPrOrigin<unknown> => {
    const found = origins.find((o) => typeof action === 'object' && action !== null && o.key in action);
    if (!found) throw new Error('This pull request was prepared by a feature that is not available here');
    return found;
  };
  const [first, ...rest] = origins.map((o) => o.schema);
  proposals.register({
    taskKind: OPEN_PR_KIND,
    integration: 'github',
    schema: rest.length ? z.union([first!, rest[0]!, ...rest.slice(1)]) : first!,
    target: (a) => of(a).target(a),
    run: (a, ctx) => of(a).run(a, ctx),
    describe: (a, r) => of(a).describe(a, (r as { url?: string } | null)?.url ?? null),
    report: (p, outcome) => of(p.action).report(p, outcome),
  });
}
