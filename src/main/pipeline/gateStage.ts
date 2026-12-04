import { stageCap } from '@shared/pipelines';
import { stageRunsOf } from './runState';
import { beginStageRun, endStageRun } from './stageRuns';
import type { Outcome, PipelineEngineDeps, StageCtx } from './types';

/** Gate: waits for the user; the last gate also proposes the merge (capped, default Act with approval). */
export async function gateStage(deps: PipelineEngineDeps, c: StageCtx): Promise<Outcome> {
  const { repos, proposals, prActions } = deps;
  const { run, pr, stage, index } = c;
  const message = stage.params.message?.trim() || 'Continue?';
  const last = index === run.pipeline.stages.length - 1;
  if (stageRunsOf(deps, run, index).some((s) => s.status === 'waiting')) return { type: 'wait', on: 'gate', reason: message };
  const { sr, job } = beginStageRun(deps, c, { queued: false });
  let mergeProposalId: string | null = null;
  if (last) {
    try {
      prActions.ownPr(pr.id, 'github.merge');
      // The commit the run ended on: the last one it pushed, or the PR's head when it pushed nothing.
      const pushed = repos.stageRuns
        .forRun(run.id)
        .filter((s) => s.status === 'done' && s.headSha)
        .at(-1)?.headSha;
      const head = pushed ?? prActions.headToMerge(repos.prs.get(pr.id) ?? pr);
      const method = (pr.mergeMethod ?? 'MERGE').toLowerCase();
      const r = await proposals.propose({
        taskKind: 'github.merge',
        action: { prId: pr.id, head },
        title: `Merge ${pr.repo}#${pr.number}`,
        preview: `Merge [${pr.repo}#${pr.number}](${pr.url}) at commit \`${head.slice(0, 12)}\` into \`${pr.baseRef}\` (${method === 'merge' ? 'merge commit' : method}). The pipeline converged. If the branch gets another commit first, GitHub refuses the merge.`,
        source: { kind: 'pipeline', id: sr.id },
        agent: { id: `pipeline:${run.id}`, trusted: false },
        cap: stageCap(stage, 'github.merge'),
      });
      mergeProposalId = r.proposal.id;
      repos.stageRuns.update(sr.id, { proposalId: r.proposal.id });
      job.log(r.executed ? 'Merged (the gate allows Act and report)' : 'Merge proposed; it waits for your approval in the Inbox');
      if (r.executed) {
        endStageRun(deps, sr, job, { status: 'done', summary: 'Merged' });
        return { type: 'done', summary: 'Merged', converged: true };
      }
    } catch (e) {
      job.log(`No merge proposal: ${e instanceof Error ? e.message : String(e)}`, 'warn');
    }
  }
  job.log(`Waiting for you: ${message}`);
  endStageRun(deps, sr, job, { status: 'waiting', summary: message });
  return { type: 'wait', on: 'gate', reason: message, state: { mergeProposalId } };
}
