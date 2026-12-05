import { stageCap, type Finding } from '@shared/pipelines';
import { JobCancelled } from '../jobs/jobs';
import { chooseFor } from './modelPass';
import { addCost, beginStageRun, endStageRun } from './stageRuns';
import type { Outcome, PipelineEngineDeps, StageCtx } from './types';
import { previewItem } from '../autonomy/preview';

/**
 * Comments: a comment review of the unresolved threads; replies and resolves are proposed
 * (github.comment_actions), and threads that need a code change are queued into the next
 * apply. `background` = a new comment arrived while the run was elsewhere (the stage listens).
 */
export async function commentsStage(deps: PipelineEngineDeps, c: StageCtx, background: boolean): Promise<Outcome> {
  const { repos, gh, proposals } = deps;
  const { run, pr, stage, index } = c;
  if (!pr.nodeId) throw new Error('PR not fully loaded yet; refresh and try again');
  const threads = await gh.unresolvedThreads(pr.nodeId);
  if (!threads.length) {
    if (!background) {
      const sr = repos.stageRuns.create({ runId: run.id, stageIndex: index, stageKind: 'comments', pass: 1, cycle: run.cycle });
      repos.stageRuns.update(sr.id, { status: 'skipped', summary: 'No unresolved review threads', finishedAt: Date.now() });
    }
    return { type: 'next' };
  }
  const choice = chooseFor(deps, run, { providerId: stage.providerId, accountId: stage.accountId, modelId: stage.modelId }, false);
  const { sr, job } = beginStageRun(deps, c, { choice, queued: false, label: background ? 'Comments (new)' : undefined });
  try {
    await job.ready;
    job.log(`${threads.length} unresolved thread${threads.length === 1 ? '' : 's'}`);
    const started = deps.commentReviewer.start(pr.id, {
      accountId: choice?.accountId ?? null,
      providerId: choice?.providerId ?? null,
      modelId: choice?.modelId ?? null,
    });
    job.log(`Comment review ${started.review.id} runs as its own process`);
    job.onCancel(() => deps.jobs.cancel(started.review.id));
    job.progress('Comment review running');
    const review = await started.done;
    job.check();
    if (review.conversationId) addCost(deps, sr, repos.usage.costForConversation(review.conversationId));
    if (review.status !== 'done') throw new Error(`The comment review failed: ${review.errorText ?? 'unknown error'}`);
    repos.stageRuns.update(sr.id, { accountId: review.accountId, modelId: review.modelId, noteId: review.noteId });
    const replies = review.actions.filter((a) => a.kind === 'reply' || a.kind === 'reply_and_resolve' || a.kind === 'resolve');
    const code = review.actions.filter((a) => a.kind === 'change_code');
    let proposed = 'no replies to post';
    if (replies.length) {
      try {
        const r = await proposals.propose({
          taskKind: 'github.comment_actions',
          action: { reviewId: review.id, actions: replies.map((a) => ({ threadId: a.threadId, kind: a.kind, reply: a.reply })) },
          title: `Reply to ${replies.length} review thread${replies.length === 1 ? '' : 's'} on ${pr.repo}#${pr.number}`,
          preview: [
            `**${replies.length} comment action(s)** on [${pr.repo}#${pr.number}](${pr.url}) as you`,
            ...replies.map((a) => previewItem(`${a.label} · ${a.kind.replace(/_/g, ' ')}`, a.reply)),
          ].join('\n'),
          source: { kind: 'pipeline', id: sr.id },
          agent: { id: `pipeline:${run.id}`, trusted: false },
          cap: stageCap(stage, 'github.comment_actions'),
        });
        repos.stageRuns.update(sr.id, { proposalId: r.proposal.id });
        proposed = r.executed
          ? `${replies.length} repl${replies.length === 1 ? 'y' : 'ies'} posted`
          : `${replies.length} repl${replies.length === 1 ? 'y' : 'ies'} proposed`;
      } catch (e) {
        proposed = `replies not proposed: ${e instanceof Error ? e.message : String(e)}`;
        job.log(proposed, 'warn');
      }
    }
    const queued: Finding[] = code.map((a) => {
      const t = review.threads.find((x) => x.id === a.threadId);
      const last = t?.comments.at(-1);
      return {
        id: `C${a.label.replace(/^T/, '')}`,
        severity: 'should fix',
        path: t?.path ?? null,
        line: t?.line ?? null,
        body: `Review comment${last?.author ? ` by ${last.author}` : ''}: ${last?.body.slice(0, 2000) ?? ''}${a.rationale ? `\n\nRecommended: ${a.rationale}` : ''}`,
        verdict: 'confirmed',
        reason: null,
        proposedFix: a.reply || null,
        isNew: false,
        source: 'comment',
      };
    });
    const summary = `${proposed}; ${queued.length} code change${queued.length === 1 ? '' : 's'} queued for the next fix`;
    endStageRun(deps, sr, job, { status: 'done', summary, findings: queued });
    const fresh = repos.pipelineRuns.get(run.id)!;
    const pending = [...fresh.state.pending.filter((f) => !queued.some((q) => q.id === f.id)), ...queued];
    if (background) {
      repos.pipelineRuns.update(run.id, { state: { ...fresh.state, pending } });
      deps.onChanged();
    }
    return { type: 'next', state: { pending } };
  } catch (e) {
    if (repos.stageRuns.get(sr.id)?.status === 'running')
      endStageRun(
        deps,
        sr,
        job,
        { status: e instanceof JobCancelled ? 'stopped' : 'failed', errorText: e instanceof Error ? e.message : String(e) },
        e instanceof JobCancelled ? null : e instanceof Error ? e.message : String(e),
      );
    throw e;
  }
}
