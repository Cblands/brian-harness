import { stageTitle, type PipelineRowInfo, type PipelineRun } from '@shared/pipelines';
import type { PrListItem } from '@shared/types';
import type { Repos } from '../db/repos';

/**
 * The open pull requests as the PRs tab lists them: each row with its reviews, follow-up, runs and
 * unread count. Each kind of data is read with one query for all rows, so the number of queries
 * does not grow with the number of pull requests.
 */
export function listPrItems(repos: Repos, now = Date.now()): PrListItem[] {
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
  const unseen = repos.notifications.openCountsBySource('pr_', now);
  const threadCounts = repos.prs.threadCounts();
  const runs = repos.pipelineRuns.latestByOpenPr();
  const reviews = repos.prReviews.summaryByOpenPr();
  const followUp = repos.reviewThreads.followUpByOpenPr();
  const commentReviews = repos.commentReviews.latestByOpenPr();
  const conflicts = repos.conflicts.latestByOpenPr();
  return repos.prs.listOpen().map((pr): PrListItem => {
    const review = reviews.get(pr.id);
    return {
      ...pr,
      latestReview: review?.latest ?? null,
      priorReviews: review ? review.count - 1 : 0,
      reviewOutdated: !!review?.done && !!pr.headSha && review.done.headSha !== pr.headSha,
      unseen: unseen.get(pr.id) ?? 0,
      unresolvedThreads: threadCounts.get(pr.id)?.unresolved ?? null,
      followUp: followUp.get(pr.id) ?? null,
      latestCommentReview: (pr.isMine && commentReviews.get(pr.id)) || null,
      latestConflictResolution: (pr.isMine && conflicts.get(pr.id)) || null,
      pipeline: pr.isMine ? pipelineRow(runs.get(pr.id)) : null,
    };
  });
}
