import { z } from 'zod';
import type { ActionProposal, ConflictResolution, PrCommentReview, PrReviewInfo } from '@shared/types';
import type { Repos } from '../db/repos/index';
import type { CommentReviewer } from './commentReviews';
import type { ConflictResolver } from './conflicts';
import type { PrActions } from './prActions';
import type { PrReviewer } from './reviews';
import type { ReviewThreads } from './reviewThreads';
import type { PipelineEngine } from '../pipeline/engine';
import type { ProposeResult, Proposals } from '../autonomy/proposals';
import { OBSERVE_MESSAGE } from '../autonomy/autonomy';

const reviewPost = z.object({
  reviewId: z.string().min(1),
  event: z.enum(['COMMENT', 'APPROVE', 'REQUEST_CHANGES', 'PENDING']),
  body: z.string(),
  comments: z.array(z.object({ id: z.string().min(1), body: z.string(), replyTo: z.string().min(1).optional() })),
});
const commentActions = z.object({
  reviewId: z.string().min(1),
  actions: z.array(
    z.object({ threadId: z.string().min(1), kind: z.enum(['reply', 'reply_and_resolve', 'resolve', 'change_code', 'none']), reply: z.string() }),
  ),
});
/**
 * Every write that depends on what a pull request holds names the commit it was proposed for.
 * `sha` is a commit Brian made and pushes itself, so a full id. `head` is a PR's head as GitHub
 * reported it: letters and digits only, so it can never be read as an option by `gh`.
 */
const sha = z.string().regex(/^([0-9a-f]{40}|[0-9a-f]{64})$/);
const prHead = z.string().regex(/^[0-9A-Za-z]{1,64}$/);
const push = z.union([z.object({ conflictId: z.string().min(1), sha }), z.object({ stageRunId: z.string().min(1), sha })]);
const prOnly = z.object({ prId: z.string().min(1) });
const prAtHead = z.object({ prId: z.string().min(1), head: prHead });

export interface GitHubWriteDeps {
  repos: Repos;
  reviewer: Pick<PrReviewer, 'validatePost' | 'post'>;
  commentReviewer: Pick<CommentReviewer, 'validatePerform' | 'perform'>;
  conflictResolver: Pick<ConflictResolver, 'validatePush' | 'push' | 'commitToPush'>;
  prActions: Pick<PrActions, 'ownPr' | 'headToMerge' | 'merge' | 'close'>;
  /** Review follow-up (threads from reviews I posted). */
  threads?: Pick<ReviewThreads, 'performReplies' | 'performResolve' | 'performApprove'>;
  /** Pipeline fix commits are pushed by the same github.push kind. */
  pipeline?: Pick<PipelineEngine, 'push'> & { prIdOfStageRun(id: string): string | null };
}

const quote = (s: string) =>
  s
    .trim()
    .split('\n')
    .map((l) => `> ${l}`)
    .join('\n');

/** Registers the five GitHub write executors. */
export function registerGitHubExecutors(p: Proposals, d: GitHubWriteDeps): void {
  p.register({
    taskKind: 'github.pr_review_post',
    integration: 'github',
    schema: reviewPost,
    prId: (a) => d.repos.prReviews.get(a.reviewId)?.prId ?? null,
    target: (a) => ({ view: 'prReview', reviewId: a.reviewId }),
    run: (a, ctx) => d.reviewer.post(a.reviewId, { event: a.event, body: a.body, comments: a.comments }, ctx),
    describe: (a, r) =>
      `Posted a ${a.event.toLowerCase().replace('_', ' ')} review${(r as { url?: string } | null)?.url ? `: ${(r as { url: string }).url}` : ''}`,
  });
  p.register({
    taskKind: 'github.comment_actions',
    integration: 'github',
    schema: commentActions,
    // The PR row and comment review page find the posting job by this id and kind.
    jobKind: 'comment_actions',
    jobId: (a) => `${a.reviewId}:actions:${Date.now().toString(36)}`,
    cancellable: true,
    prId: (a) => d.repos.commentReviews.get(a.reviewId)?.prId ?? null,
    target: (a) => ({ view: 'prCommentReview', id: a.reviewId }),
    run: (a, ctx) => d.commentReviewer.perform(a.reviewId, a.actions, ctx),
    describe: (_a, r) => {
      const x = r as { ok: number; failed: number } | null;
      return x ? `${x.ok} comment action(s) posted${x.failed ? `, ${x.failed} failed` : ''}` : 'Comment actions posted';
    },
  });
  if (d.threads) {
    const threads = d.threads;
    const prOfThread = (id: string | undefined) => (id ? (d.repos.reviewThreads.get(id)?.prId ?? null) : null);
    p.register({
      taskKind: 'github.thread_reply',
      integration: 'github',
      schema: z.object({ items: z.array(z.object({ id: z.string().min(1), body: z.string().min(1) })).min(1) }),
      prId: (a) => prOfThread(a.items[0]?.id),
      target: (a) => {
        const prId = prOfThread(a.items[0]?.id);
        return prId ? { view: 'prThreads', prId } : null;
      },
      run: (a, ctx) => threads.performReplies(a.items, ctx),
      describe: (_a, r) =>
        `Posted ${(r as { posted?: number } | null)?.posted ?? 0} review thread repl${(r as { posted?: number } | null)?.posted === 1 ? 'y' : 'ies'}`,
    });
    p.register({
      taskKind: 'github.thread_resolve',
      integration: 'github',
      schema: z.object({ ids: z.array(z.string().min(1)).min(1), by: z.enum(['brian', 'me']) }),
      prId: (a) => prOfThread(a.ids[0]),
      target: (a) => {
        const prId = prOfThread(a.ids[0]);
        return prId ? { view: 'prThreads', prId } : null;
      },
      run: (a, ctx) => threads.performResolve(a.ids, a.by, ctx),
      describe: (_a, r) => `Resolved ${(r as { resolved?: number } | null)?.resolved ?? 0} review thread(s)`,
      // Shown on the Threads page; a resolve needs no Inbox report.
      report: () => {},
    });
    p.register({
      taskKind: 'github.pr_approve',
      integration: 'github',
      schema: prAtHead,
      prId: (a) => a.prId,
      target: (a) => ({ view: 'prThreads', prId: a.prId }),
      run: (a, ctx) => threads.performApprove(a.prId, a.head, ctx),
      describe: (a) => `Approved ${a.prId}`,
    });
  }
  p.register({
    taskKind: 'github.push',
    integration: 'github',
    schema: push,
    prId: (a) => ('conflictId' in a ? (d.repos.conflicts.get(a.conflictId)?.prId ?? null) : (d.pipeline?.prIdOfStageRun(a.stageRunId) ?? null)),
    target: (a) => {
      if ('conflictId' in a) return { view: 'conflictResolution', id: a.conflictId };
      const prId = d.pipeline?.prIdOfStageRun(a.stageRunId);
      return prId ? { view: 'prs', prId } : null;
    },
    run: (a, ctx) => {
      if ('conflictId' in a) return d.conflictResolver.push(a.conflictId, a.sha, ctx);
      if (!d.pipeline) throw new Error('Pipelines are not available here');
      return d.pipeline.push(a.stageRunId, a.sha, ctx);
    },
    describe: (a, r) =>
      `Pushed ${'conflictId' in a ? 'the conflict resolution' : 'the pipeline fixes'} to ${(r as { branch?: string } | null)?.branch ?? 'the PR branch'}`,
  });
  p.register({
    taskKind: 'github.merge',
    integration: 'github',
    schema: prAtHead,
    prId: (a) => a.prId,
    target: (a) => ({ view: 'prs', prId: a.prId }),
    run: (a, ctx) => d.prActions.merge(a.prId, a.head, ctx),
    describe: (a) => `Merged ${a.prId}`,
  });
  p.register({
    taskKind: 'github.close',
    integration: 'github',
    schema: prOnly,
    prId: (a) => a.prId,
    target: (a) => ({ view: 'prs', prId: a.prId }),
    run: (a, ctx) => d.prActions.close(a.prId, ctx),
    describe: (a) => `Closed ${a.prId}`,
  });
}

/**
 * The GitHub write buttons. Each validates, then proposes with `confirmed: true` (the user
 * clicked and, below Act and report, confirmed): at Act with approval that runs it now, at
 * Propose it waits in the Inbox, at Observe it is refused.
 */
export class GitHubWrites {
  constructor(
    private readonly proposals: Proposals,
    private readonly d: GitHubWriteDeps,
  ) {}

  /** Observe refuses before any other check, so the reason shown is the dial. */
  private notObserve(kind: string): void {
    if (this.d.repos.autonomy.level(kind) === 'observe') throw new Error(OBSERVE_MESSAGE(kind));
  }

  async postReview(
    reviewId: string,
    sel: Omit<z.infer<typeof reviewPost>, 'reviewId'>,
  ): Promise<{ review: PrReviewInfo; proposal: ActionProposal; executed: boolean }> {
    this.notObserve('github.pr_review_post');
    const { pr, payload } = this.d.reviewer.validatePost(reviewId, sel);
    const preview = [
      `**${sel.event === 'PENDING' ? 'Pending' : sel.event.toLowerCase().replace('_', ' ')} review** on [${pr.repo}#${pr.number}](${pr.url}) as you`,
      payload.body ? `\n${quote(payload.body)}` : '',
      ...payload.comments.map((c) => `\n- \`${c.path}${'line' in c && c.line ? `:${c.line}` : ''}\`: ${c.body.split('\n')[0]}`),
    ].join('\n');
    const r = await this.proposals.propose({
      taskKind: 'github.pr_review_post',
      action: { reviewId, ...sel },
      title: `Post review on ${pr.repo}#${pr.number}`,
      preview,
      source: { kind: 'pr_review', id: reviewId },
      confirmed: true,
    });
    return { review: this.d.repos.prReviews.get(reviewId)!, ...pick(r) };
  }

  async performCommentActions(
    reviewId: string,
    actions: z.infer<typeof commentActions>['actions'],
  ): Promise<{ review: PrCommentReview; proposal: ActionProposal; executed: boolean }> {
    this.notObserve('github.comment_actions');
    const { review, pending } = this.d.commentReviewer.validatePerform(reviewId, actions);
    const pr = this.d.repos.prs.get(review.prId);
    const label = (threadId: string) => review.actions.find((a) => a.threadId === threadId)?.label ?? threadId;
    const preview = [
      `**${pending.length} comment action(s)** on ${pr ? `[${pr.repo}#${pr.number}](${pr.url})` : review.prId} as you`,
      ...pending.map((a) => `- ${label(a.threadId)} · ${a.kind.replace(/_/g, ' ')}${a.reply.trim() ? `: ${a.reply.trim().split('\n')[0]}` : ''}`),
    ].join('\n');
    const r = await this.proposals.propose({
      taskKind: 'github.comment_actions',
      action: { reviewId, actions },
      title: `Reply to review threads on ${pr ? `${pr.repo}#${pr.number}` : review.prId}`,
      preview,
      source: { kind: 'comment_review', id: reviewId },
      confirmed: true,
    });
    return { review: this.d.repos.commentReviews.get(reviewId)!, ...pick(r) };
  }

  async pushConflictResolution(id: string): Promise<{ run: ConflictResolution; proposal: ActionProposal; executed: boolean }> {
    this.notObserve('github.push');
    const run = this.d.conflictResolver.validatePush(id);
    const pr = this.d.repos.prs.get(run.prId);
    const commit = await this.d.conflictResolver.commitToPush(id);
    const r = await this.proposals.propose({
      taskKind: 'github.push',
      action: { conflictId: id, sha: commit },
      title: `Push conflict resolution to ${run.headRef}${pr ? ` (${pr.repo}#${pr.number})` : ''}`,
      preview: `Plain \`git push\` of the local merge commit \`${commit.slice(0, 12)}\` to \`${run.headRef}\` (never forced). Conflicted files: ${run.files.map((f) => `\`${f}\``).join(', ') || 'none'}.`,
      source: { kind: 'conflict', id },
      confirmed: true,
    });
    return { run: this.d.repos.conflicts.get(id)!, ...pick(r) };
  }

  async mergeOrClose(prId: string, what: 'merge' | 'close'): Promise<{ proposal: ActionProposal; executed: boolean }> {
    const kind = what === 'merge' ? 'github.merge' : 'github.close';
    this.notObserve(kind);
    const pr = this.d.prActions.ownPr(prId, kind);
    const method = (pr.mergeMethod ?? 'MERGE').toLowerCase();
    const head = what === 'merge' ? this.d.prActions.headToMerge(pr) : null;
    const r = await this.proposals.propose({
      taskKind: kind,
      action: head ? { prId, head } : { prId },
      title: `${what === 'merge' ? 'Merge' : 'Close'} ${pr.repo}#${pr.number}`,
      preview:
        what === 'merge'
          ? `Merge [${pr.repo}#${pr.number}](${pr.url}) at commit \`${head!.slice(0, 12)}\` into \`${pr.baseRef}\` (${method === 'merge' ? 'merge commit' : method}). If the branch gets another commit first, GitHub refuses the merge.`
          : `Close [${pr.repo}#${pr.number}](${pr.url}) without merging.`,
      source: { kind: 'pr', id: prId },
      confirmed: true,
    });
    return pick(r);
  }
}

function pick(r: ProposeResult): { proposal: ActionProposal; executed: boolean } {
  return { proposal: r.proposal, executed: r.executed };
}
