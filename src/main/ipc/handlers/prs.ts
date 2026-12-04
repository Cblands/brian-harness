import { stageTitle, type PipelineRowInfo, type PipelineRun } from '@shared/pipelines';
import type { PrListItem } from '@shared/types';
import type { prsRequests } from '@shared/ipc/prs';
import type { AreaHandlers, HandlerDeps } from './deps';
import type { Helpers } from './helpers';

export function prsHandlers(d: HandlerDeps, h: Helpers) {
  const { repos } = d;
  const { openProposal } = h;
  const pipelineRow = (run: PipelineRun | undefined): PipelineRowInfo | null => {
    if (!run) return null;
    const stage = run.pipeline.stages[run.currentStage];
    const running = run.status === 'running' ? (repos.stageRuns.forRun(run.id).find((s) => s.status === 'running') ?? null) : null;
    return {
      runId: run.id,
      status: run.status,
      pipelineName: run.pipeline.name,
      stageIndex: run.currentStage,
      stageCount: run.pipeline.stages.length,
      stageTitle: stage ? stageTitle(stage) : null,
      cycle: run.cycle,
      waitReason: run.waitReason,
      waitingOn: run.state.waitingOn,
      costUsd: run.costUsd,
      summary: run.summary,
      runningStageRunId: running?.id ?? null,
      finishedAt: run.finishedAt,
    };
  };

  return {
    'prs:list': () => {
      const unseen = repos.notifications.openCountsBySource('pr_', Date.now());
      const threadCounts = repos.prs.threadCounts();
      const runs = repos.pipelineRuns.latestByPr();
      return repos.prs.listOpen().map((pr): PrListItem => {
        const tracked = repos.reviewThreads.forPr(pr.id);
        const reviews = repos.prReviews.forPr(pr.id);
        const latestDone = reviews.find((r) => r.status === 'done') ?? null;
        return {
          ...pr,
          latestReview: reviews[0] ?? null,
          priorReviews: Math.max(0, reviews.length - 1),
          reviewOutdated: !!latestDone && !!pr.headSha && latestDone.headSha !== pr.headSha,
          unseen: unseen.get(pr.id) ?? 0,
          unresolvedThreads: threadCounts.get(pr.id)?.unresolved ?? null,
          followUp: tracked.length
            ? {
                needsYou: tracked.filter((t) => t.state === 'needs_you').length,
                tracked: tracked.length,
                ready: tracked.every((t) => t.state === 'resolved' || t.state === 'skipped'),
              }
            : null,
          latestCommentReview: (() => {
            const c = pr.isMine ? repos.commentReviews.latestForPr(pr.id) : null;
            return c ? { id: c.id, status: c.status, createdAt: c.createdAt, errorText: c.errorText } : null;
          })(),
          latestConflictResolution: (() => {
            const c = pr.isMine ? repos.conflicts.latestForPr(pr.id) : null;
            return c ? { id: c.id, status: c.status, createdAt: c.createdAt, errorText: c.errorText, progress: c.progress } : null;
          })(),
          pipeline: pr.isMine ? pipelineRow(runs.get(pr.id)) : null,
        };
      });
    },
    'prs:refresh': async () => {
      await d.github.poll({ manual: true });
      return d.github.status();
    },
    'prs:review': (r) => d.reviewer.start(r.prId, { accountId: r.accountId, providerId: r.providerId, modelId: r.modelId }).review,
    'prs:getReview': (r) => {
      const review = repos.prReviews.get(r.reviewId);
      if (!review) throw new Error('Review not found');
      const pr = repos.prs.get(review.prId);
      if (r.markOpened && review.status === 'done') {
        d.tracker.track('pr_review_opened', {
          refKind: 'pr',
          refId: review.prId,
          accountId: review.accountId,
          modelId: review.modelId,
          meta: { reviewId: review.id },
        });
      }
      return {
        review,
        pr,
        note: review.noteId ? repos.brainNotes.get(review.noteId) : null,
        history: repos.prReviews.forPr(review.prId),
        autonomy: repos.autonomy.level('github.pr_review_post'),
        proposal: openProposal('pr_review', review.id),
      };
    },
    'prs:postReview': (r) => d.githubWrites.postReview(r.reviewId, { event: r.event, body: r.body, comments: r.comments }),
    'prs:reviewDefaults': () => ({
      accountId: repos.settings.get('pr_review_account_id') || null,
      providerId: repos.settings.get('pr_review_provider_id') || null,
      modelId: repos.settings.get('pr_review_model_id') || null,
    }),
    'prs:merge': (r) => d.githubWrites.mergeOrClose(r.prId, 'merge'),
    'prs:close': (r) => d.githubWrites.mergeOrClose(r.prId, 'close'),
    'prs:reviewers': (r) => {
      const pr = repos.prs.get(r.prId);
      if (!pr?.nodeId) throw new Error('This PR is not fully loaded yet; refresh and try again');
      return d.gh.prReviewers(pr.nodeId);
    },
    'prs:seen': (r) => {
      const n = repos.notifications.resolveBySource(r.prId, 'pr_');
      if (n) {
        d.inboxChanged();
        d.changed('prs');
      }
      return n;
    },
  } satisfies AreaHandlers<typeof prsRequests>;
}
