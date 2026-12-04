import type { Finding, PipelineRun, PipelineRunState, StageRun } from '@shared/pipelines';
import { removeWorktree } from '../github/workspace';
import type { Outcome, PipelineEngineDeps } from './types';

// A run's state transitions: which stage runs belong to the current cycle, where a fix cycle
// returns to, applying a stage's outcome, and ending a run.

export function stageRunsOf(deps: PipelineEngineDeps, run: PipelineRun, index: number): StageRun[] {
  return deps.repos.stageRuns.forRun(run.id).filter((s) => s.stageIndex === index && s.cycle === run.cycle);
}

/** The apply stage a fix cycle returns to: the nearest one before `from`, else the first one. */
export function applyIndex(run: PipelineRun, from: number): number | null {
  const stages = run.pipeline.stages;
  for (let i = Math.min(from, stages.length - 1); i >= 0; i--) if (stages[i]!.kind === 'apply') return i;
  const i = stages.findIndex((s) => s.kind === 'apply');
  return i >= 0 ? i : null;
}

/**
 * Back to the apply stage for another fix cycle, unless that would exceed max_fix_cycles:
 * then the run pauses for a human.
 */
export function loopBack(
  deps: PipelineEngineDeps,
  run: PipelineRun,
  reason: string,
  target: number | null,
  pending: Finding[],
  extra: Partial<PipelineRunState> = {},
): Outcome {
  const max = Math.max(1, run.pipeline.maxFixCycles);
  if (target === null)
    return { type: 'pause', reason: `Findings need fixing (${reason}), but this pipeline has no Apply stage.`, state: { pending, ...extra } };
  if (run.cycle + 1 >= max) {
    deps.tracker?.track('pipeline_gave_up', { refKind: 'pr', refId: run.prId, meta: { runId: run.id, cycles: max, reason } });
    return { type: 'pause', reason: `Needs a human: ${max} cycle${max === 1 ? '' : 's'} without convergence (${reason}).`, state: { pending, ...extra } };
  }
  deps.tracker?.track('fix_cycle', { refKind: 'pr', refId: run.prId, meta: { runId: run.id, cycle: run.cycle + 1, reason } });
  return { type: 'goto', stage: target, cycle: run.cycle + 1, state: { pending, ...extra } };
}

/** Applies a stage's outcome. Returns whether the run keeps going. A Pause or Stop by the user wins. */
export function settle(deps: PipelineEngineDeps, run: PipelineRun, index: number, o: Outcome): boolean {
  const { repos } = deps;
  if (run.status === 'stopped' || run.status === 'done' || run.status === 'failed') return false;
  const userPaused = run.status === 'paused';
  const state: PipelineRunState = { ...run.state, ...('state' in o ? (o.state ?? {}) : {}) };
  switch (o.type) {
    case 'next':
      repos.pipelineRuns.update(run.id, {
        currentStage: index + 1,
        waitReason: userPaused ? run.waitReason : null,
        state: { ...state, approvedStage: null, waitingOn: userPaused ? 'user' : null },
      });
      break;
    case 'goto':
      repos.pipelineRuns.update(run.id, {
        currentStage: o.stage,
        cycle: o.cycle,
        waitReason: userPaused ? run.waitReason : null,
        state: { ...state, approvedStage: null, waitingOn: userPaused ? 'user' : null },
      });
      break;
    case 'wait':
      repos.pipelineRuns.update(run.id, {
        status: userPaused ? 'paused' : 'waiting_approval',
        waitReason: userPaused ? run.waitReason : o.reason,
        seenAt: null,
        state: { ...state, waitingOn: o.on },
      });
      deps.onChanged();
      return false;
    case 'pause':
      repos.pipelineRuns.update(run.id, { status: 'paused', waitReason: o.reason, seenAt: null, state: { ...state, waitingOn: 'user' } });
      deps.onChanged();
      return false;
    case 'done':
      repos.pipelineRuns.update(run.id, { state });
      finish(deps, repos.pipelineRuns.get(run.id)!, 'done', o.summary, o.converged);
      return false;
    case 'stopped':
      finish(deps, run, 'stopped', o.summary);
      return false;
  }
  deps.onChanged();
  return !userPaused;
}

export function finish(deps: PipelineEngineDeps, run: PipelineRun, status: 'done' | 'stopped' | 'failed', summary: string, converged = false): PipelineRun {
  const r = deps.repos.pipelineRuns.update(run.id, { status, summary, waitReason: null, finishedAt: Date.now(), state: { ...run.state, waitingOn: null } });
  deps.tracker?.track('pipeline_run', { refKind: 'pr', refId: run.prId, meta: { runId: run.id, event: status, cycles: run.cycle, costUsd: r.costUsd } });
  if (status === 'done' && converged) deps.tracker?.track('pipeline_converged', { refKind: 'pr', refId: run.prId, meta: { runId: run.id, cycles: run.cycle } });
  deps.onChanged();
  deps.onFinished?.(r);
  return r;
}

export function closedSummary(deps: PipelineEngineDeps, prId: string): { status: 'done' | 'stopped'; summary: string } {
  const final = deps.repos.prs.finalState(prId);
  return final === 'merged'
    ? { status: 'done', summary: 'The PR was merged' }
    : { status: 'stopped', summary: final === 'closed' ? 'The PR was closed' : 'The PR is no longer open' };
}

export function rejectQuietly(deps: PipelineEngineDeps, proposalId: string): void {
  const p = deps.repos.proposals.get(proposalId);
  if (p?.status === 'proposed') {
    try {
      deps.proposals.reject(proposalId);
    } catch {
      /* decided meanwhile */
    }
  }
}

/** Ends an active run: cancels its running stage, discards prepared commits and undecided proposals. */
export async function terminate(deps: PipelineEngineDeps, run: PipelineRun, end: { status: 'done' | 'stopped'; summary: string }): Promise<PipelineRun> {
  const { repos } = deps;
  if (!['running', 'paused', 'waiting_approval'].includes(run.status)) return run;
  const ended = finish(deps, run, end.status, end.summary);
  for (const sr of repos.stageRuns.forRun(run.id)) {
    if (sr.status === 'running') deps.jobs.cancel(sr.id);
    if (sr.status === 'waiting') {
      await removeWorktree(deps, sr.repoPath, sr.worktreePath).catch(() => {});
      repos.stageRuns.update(sr.id, { status: 'stopped', worktreePath: null, errorText: end.summary, finishedAt: Date.now() });
    }
    if (sr.proposalId) rejectQuietly(deps, sr.proposalId);
  }
  if (run.state.mergeProposalId) rejectQuietly(deps, run.state.mergeProposalId);
  deps.onChanged();
  return ended;
}
