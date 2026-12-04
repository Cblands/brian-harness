import { stageCap, type StageRun } from '@shared/pipelines';
import type { ExecCtx } from '../autonomy/proposals';
import type { Outcome, PipelineEngineDeps, StageCtx } from './types';

/** Proposes the push of an apply stage's prepared commit (github.push under the stage's cap). */
export async function proposePush(deps: PipelineEngineDeps, c: StageCtx, sr: StageRun): Promise<Outcome> {
  const { repos, proposals } = deps;
  const { run, pr, stage } = c;
  try {
    const r = await proposals.propose({
      taskKind: 'github.push',
      action: { stageRunId: sr.id, sha: sr.headSha },
      title: `Push pipeline fixes to ${pr.headRef} (${pr.repo}#${pr.number})`,
      preview: `Plain \`git push\` of commit \`${sr.headSha?.slice(0, 12)}\` to \`${pr.headRef}\` (never forced). ${sr.summary ?? ''}\n\nThe fix report is in the PR's pipeline timeline.`,
      source: { kind: 'pipeline', id: sr.id },
      agent: { id: `pipeline:${run.id}`, trusted: false },
      cap: stageCap(stage, 'github.push'),
    });
    repos.stageRuns.update(sr.id, { proposalId: r.proposal.id });
    if (r.executed) return { type: 'next', state: { pushedSha: sr.headSha } };
    return {
      type: 'wait',
      on: 'proposal',
      reason:
        r.decision === 'propose_only'
          ? 'The push waits in the Inbox (github.push is at Propose: approving it offers to raise it)'
          : 'Approve the push in the Inbox',
    };
  } catch (e) {
    // Observe refuses, or the push itself failed: the commit stays prepared for a Resume.
    return { type: 'pause', reason: `Not pushed: ${e instanceof Error ? e.message : String(e)}. Resume proposes it again; Stop discards the fix.` };
  }
}

/** Re-entering an apply stage whose commit waits for its push. */
export async function resumePush(deps: PipelineEngineDeps, c: StageCtx, sr: StageRun): Promise<Outcome> {
  const { repos } = deps;
  if (!sr.proposalId) return proposePush(deps, c, sr);
  const p = repos.proposals.get(sr.proposalId);
  if (!p || p.status === 'proposed' || p.status === 'approved' || p.status === 'executing')
    return { type: 'wait', on: 'proposal', reason: 'Approve the push in the Inbox' };
  if (p.status === 'executed') return { type: 'next', state: { pushedSha: sr.headSha } };
  return { type: 'pause', reason: `The push was ${p.status}${p.errorText ? `: ${p.errorText}` : ''}. Resume proposes it again; Stop discards the fix.` };
}

/** The github.push executor for pipeline commits (only Proposals calls this; audit-logged). */
export async function pushStageCommit(deps: PipelineEngineDeps, stageRunId: string, sha: string, ctx: ExecCtx): Promise<{ branch: string; sha: string }> {
  const { repos, worktree } = deps;
  const sr = repos.stageRuns.get(stageRunId);
  if (!sr || sr.status !== 'waiting' || !sr.worktreePath || !sr.headSha) throw new Error('Nothing to push (the pipeline fix was discarded)');
  if (sr.headSha !== sha) throw new Error(`The prepared commit is no longer ${sha.slice(0, 12)}, the one this push was proposed for`);
  const run = repos.pipelineRuns.get(sr.runId);
  const pr = run ? repos.prs.get(run.prId) : null;
  if (!run || !pr?.headRef) throw new Error('Unknown PR');
  if (pr.closedAt) throw new Error('The PR is no longer open');
  await worktree.push(sr.worktreePath, pr.headRef, sha, ctx, { prId: pr.id, stageRunId });
  await worktree.remove(sr.repoPath, sr.worktreePath).catch(() => {});
  repos.stageRuns.update(sr.id, {
    status: 'done',
    worktreePath: null,
    summary: `${sr.summary?.replace(/ waiting to be pushed$/, '') ?? ''}; pushed`,
    finishedAt: Date.now(),
  });
  repos.pipelineRuns.update(run.id, { state: { ...repos.pipelineRuns.get(run.id)!.state, pushedSha: sr.headSha } });
  deps.onChanged();
  void deps.afterPush?.(pr.id).catch(() => {});
  return { branch: pr.headRef, sha: sr.headSha };
}
