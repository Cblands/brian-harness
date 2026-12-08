import type { BrianEvent } from '@shared/agents';
import { stageTitle, type Pipeline, type PipelineRun } from '@shared/pipelines';
import type { ActionProposal } from '@shared/types';
import { JobCancelled } from '../jobs/jobs';
import type { ExecCtx } from '../autonomy/proposals';
import { removeWorktree } from '../github/workspace';
import { applyStage } from './applyStage';
import { overBudget } from './budget';
import { ciWatchStage } from './ciWatchStage';
import { commentsStage } from './commentsStage';
import { gateStage } from './gateStage';
import { pushStageCommit } from './push';
import { reviewStage } from './reviewStage';
import { applyIndex, closedSummary, finish, loopBack, settle, stageRunsOf, terminate } from './runState';
import type { StageCheckout } from './tools';
import type { Outcome, PipelineEngineDeps, StageCtx } from './types';

// The engine's pieces live next to this file: run-state transitions (runState), stage runs and
// their jobs (stageRuns), model choice and the read-only model pass (modelPass), and one file per
// stage (reviewStage, applyStage with push, ciWatchStage, commentsStage, gateStage).
export type { PipelineEngineDeps } from './types';

/**
 * The PR pipeline engine: a state machine advancing `pipeline_runs`, one
 * `pipeline_stage` job per stage run (so Processes shows and can stop it). Pauses and pending
 * proposals put a run in `waiting_approval` with an Inbox row; approving resumes it. Every
 * write is a proposal under the stage's (lowered) autonomy level. Runs survive restarts: on
 * boot, running runs re-enter their current stage.
 */
export class PipelineEngine {
  private readonly driving = new Set<string>();
  /** Read-only checkouts of running review/validator passes, by stage run id (for the repo tools). */
  private readonly checkouts = new Map<string, StageCheckout>();
  private off: (() => void) | null = null;
  /** The app is quitting: cancelled stages leave their runs `running` so the next launch resumes them. */
  private closing = false;

  constructor(private readonly deps: PipelineEngineDeps) {}

  // ------------------------------------------------------------------ lifecycle

  /** Subscribes to PR events (auto-start, listening comments) and resumes interrupted runs. */
  async start(): Promise<void> {
    this.off = this.deps.bus?.on((e) => this.onEvent(e)) ?? null;
    await this.recover();
  }

  stopListening(): void {
    this.off?.();
    this.off = null;
  }

  /** Call before the app cancels its jobs on quit: runs stay `running` and resume on the next launch. */
  shutdown(): void {
    this.closing = true;
    this.stopListening();
  }

  /** Stage runs cut off by a quit fail (their worktrees removed); running runs re-enter their stage. */
  async recover(): Promise<void> {
    const { repos } = this.deps;
    for (const sr of repos.stageRuns.interrupted()) {
      await removeWorktree(this.deps, sr.repoPath, sr.worktreePath).catch(() => {});
      repos.stageRuns.update(sr.id, { status: 'failed', errorText: 'Interrupted (app quit)', worktreePath: null, finishedAt: Date.now() });
    }
    for (const run of repos.pipelineRuns.listActive()) if (run.status === 'running') void this.drive(run.id);
  }

  /** Starts a pipeline on one of my PRs (Start button, or auto-start). */
  startRun(prId: string, pipelineId: string | null, opts: { auto?: boolean } = {}): PipelineRun {
    const { repos } = this.deps;
    const pr = repos.prs.get(prId);
    if (!pr) throw new Error('Unknown PR');
    if (!pr.isMine) throw new Error('Pipelines run only on your own PRs');
    if (pr.closedAt) throw new Error('The PR is no longer open');
    if (repos.pipelineRuns.activeForPr(prId)) throw new Error('A pipeline is already running on this PR');
    const pipeline: Pipeline | null = pipelineId ? repos.pipelines.get(pipelineId) : repos.pipelines.forRepo(pr.repo);
    if (!pipeline) throw new Error('Unknown pipeline');
    if (!pipeline.stages.length) throw new Error(`${pipeline.name} has no stages`);
    let run = repos.pipelineRuns.create({ pipeline, prId });
    // Start is the approval for the first stage; an auto-start waits like any other pause.
    if (!opts.auto) run = repos.pipelineRuns.update(run.id, { state: { ...run.state, approvedStage: 0 } });
    this.deps.tracker?.track('pipeline_run', {
      refKind: 'pr',
      refId: prId,
      meta: { runId: run.id, event: 'started', auto: !!opts.auto, pipeline: pipeline.name },
    });
    this.deps.onChanged();
    void this.drive(run.id);
    return run;
  }

  /** Continue: approve the stage it waits to start, or pass a gate. */
  approve(runId: string): PipelineRun {
    const { repos } = this.deps;
    const run = repos.pipelineRuns.get(runId);
    if (!run) throw new Error('Unknown pipeline run');
    if (run.status !== 'waiting_approval') throw new Error(`This run is ${run.status.replace('_', ' ')}`);
    if (run.state.waitingOn === 'proposal') throw new Error('This run waits for a proposal; approve it in the Inbox');
    if (run.state.waitingOn === 'gate') {
      for (const sr of stageRunsOf(this.deps, run, run.currentStage).filter((s) => s.status === 'waiting'))
        repos.stageRuns.update(sr.id, { status: 'done', summary: 'Approved', finishedAt: Date.now() });
      const outcome: Outcome = run.state.pending.length
        ? loopBack(this.deps, run, 'review comments asked for code changes', applyIndex(run, run.currentStage), run.state.pending)
        : { type: 'next' };
      const next = repos.pipelineRuns.update(runId, { status: 'running', waitReason: null, state: { ...run.state, waitingOn: null } });
      settle(this.deps, next, run.currentStage, outcome);
    } else {
      repos.pipelineRuns.update(runId, { status: 'running', waitReason: null, state: { ...run.state, approvedStage: run.currentStage, waitingOn: null } });
    }
    this.deps.onChanged();
    void this.drive(runId);
    return repos.pipelineRuns.get(runId)!;
  }

  /** Pause: the current stage finishes; nothing new starts until Resume. */
  pause(runId: string): PipelineRun {
    const run = this.deps.repos.pipelineRuns.get(runId);
    if (!run) throw new Error('Unknown pipeline run');
    if (run.status !== 'running' && run.status !== 'waiting_approval') throw new Error(`This run is ${run.status.replace('_', ' ')}`);
    const r = this.deps.repos.pipelineRuns.update(runId, { status: 'paused', waitReason: 'Paused by you', seenAt: Date.now() });
    this.deps.onChanged();
    return r;
  }

  /**
   * Resume a paused run: it re-enters its current stage, which counts as approving that stage. Not
   * so for a run that was paused while it waited for you to approve a stage or a gate: Resume puts
   * the question back, because only Continue, which the main process asks about, answers it.
   */
  resume(runId: string): PipelineRun {
    const { repos } = this.deps;
    const run = repos.pipelineRuns.get(runId);
    if (!run) throw new Error('Unknown pipeline run');
    if (run.status !== 'paused') throw new Error(`This run is ${run.status.replace('_', ' ')}`);
    // A push that was rejected, expired or failed is proposed again.
    for (const sr of stageRunsOf(this.deps, run, run.currentStage).filter((s) => s.status === 'waiting' && s.proposalId)) {
      const p = repos.proposals.get(sr.proposalId!);
      if (p && ['rejected', 'expired', 'failed'].includes(p.status)) repos.stageRuns.update(sr.id, { proposalId: null });
    }
    const asked = run.state.waitingOn === 'stage' || run.state.waitingOn === 'gate';
    repos.pipelineRuns.update(runId, {
      status: 'running',
      waitReason: null,
      seenAt: null,
      state: { ...run.state, approvedStage: asked ? run.state.approvedStage : run.currentStage, waitingOn: null },
    });
    this.deps.onChanged();
    void this.drive(runId);
    return repos.pipelineRuns.get(runId)!;
  }

  /** Stop: cancels the running stage, discards prepared commits and undecided proposals. */
  async stop(runId: string): Promise<PipelineRun> {
    const run = this.deps.repos.pipelineRuns.get(runId);
    if (!run) throw new Error('Unknown pipeline run');
    return terminate(this.deps, run, { status: 'stopped', summary: 'Stopped by you' });
  }

  /** Ends active runs whose PR was merged or closed (outside the pipeline too). Called after polls and PR writes. */
  async sweepClosed(): Promise<void> {
    const { repos } = this.deps;
    for (const run of repos.pipelineRuns.listActive()) {
      const pr = repos.prs.get(run.prId);
      if (!pr || pr.closedAt) await terminate(this.deps, run, closedSummary(this.deps, run.prId));
    }
  }

  /** Inbox "Ack": hides the run's row until it next needs the user. */
  markSeen(runId: string): void {
    this.deps.repos.pipelineRuns.update(runId, { seenAt: Date.now() });
    this.deps.onChanged();
  }

  /** A proposal a run waits on was decided (Proposals calls this after execute/reject). */
  onProposalDecided(p: ActionProposal): void {
    const { repos } = this.deps;
    if (p.sourceKind !== 'pipeline' || !p.sourceId) return;
    const sr = repos.stageRuns.get(p.sourceId);
    if (!sr) return;
    const run = repos.pipelineRuns.get(sr.runId);
    if (!run || (run.status !== 'waiting_approval' && run.status !== 'paused')) return;
    if (p.taskKind === 'github.merge') {
      if (p.status !== 'executed') return;
      for (const g of stageRunsOf(this.deps, run, run.currentStage).filter((s) => s.status === 'waiting'))
        repos.stageRuns.update(g.id, { status: 'done', summary: 'Merged', finishedAt: Date.now() });
      finish(this.deps, run, 'done', 'Merged', true);
      this.deps.onChanged();
      return;
    }
    if (p.taskKind !== 'github.push' || sr.stageIndex !== run.currentStage) return;
    if (p.status === 'executed') {
      const next = repos.pipelineRuns.update(run.id, { currentStage: run.currentStage + 1, state: { ...run.state, approvedStage: null } });
      if (run.status === 'waiting_approval') {
        repos.pipelineRuns.update(run.id, { status: 'running', waitReason: null, state: { ...next.state, waitingOn: null } });
        void this.drive(run.id);
      }
    } else if (run.status === 'waiting_approval') {
      const why = p.status === 'failed' ? `The push failed: ${p.errorText ?? 'unknown error'}` : `The push was ${p.status}`;
      repos.pipelineRuns.update(run.id, {
        status: 'paused',
        waitReason: `${why}. Resume proposes it again; Stop discards the fix.`,
        seenAt: null,
        state: { ...run.state, waitingOn: 'user' },
      });
    }
    this.deps.onChanged();
  }

  private onEvent(e: BrianEvent): void {
    const { repos } = this.deps;
    const prId = e.payload.prId;
    if (!prId) return;
    try {
      if (e.name === 'pr.opened_by_me' || e.name === 'pr.ready_for_review') {
        const pr = repos.prs.get(prId);
        if (!pr?.isMine || repos.pipelineRuns.activeForPr(prId)) return;
        const pipeline = repos.pipelines.forRepo(pr.repo);
        if (pipeline.autoStart) this.startRun(prId, pipeline.id, { auto: true });
      } else if (e.name === 'pr.new_comment') {
        // The comments stage keeps listening while the run is active.
        const run = repos.pipelineRuns.activeForPr(prId);
        if (!run || (this.driving.has(run.id) && run.pipeline.stages[run.currentStage]?.kind === 'comments')) return;
        const index = run.pipeline.stages.findIndex((s) => s.kind === 'comments');
        if (index < 0 || index > run.currentStage) return;
        if (repos.stageRuns.forRun(run.id).some((s) => s.stageKind === 'comments' && s.status === 'running')) return;
        // A run that has spent its budget starts no model run for a comment either. The comment stays in the Inbox.
        if (overBudget(this.deps, run.id)) return;
        const pr = repos.prs.get(prId);
        if (pr) void commentsStage(this.deps, { run, pr, stage: run.pipeline.stages[index]!, index }, true).catch(() => {});
      }
    } catch {
      /* a bad event must not break the bus */
    }
  }

  // ------------------------------------------------------------------ the state machine

  async drive(runId: string): Promise<void> {
    const { repos } = this.deps;
    if (this.driving.has(runId)) return;
    this.driving.add(runId);
    try {
      for (let guard = 0; guard < 500; guard++) {
        const run = repos.pipelineRuns.get(runId);
        if (!run || run.status !== 'running') return;
        const pr = repos.prs.get(run.prId);
        if (!pr || pr.closedAt) {
          await terminate(this.deps, run, closedSummary(this.deps, run.prId));
          return;
        }
        const stages = run.pipeline.stages;
        if (run.currentStage >= stages.length) {
          finish(this.deps, run, 'done', 'Every stage finished', true);
          return;
        }
        const stage = stages[run.currentStage]!;
        const spent = overBudget(this.deps, run.id);
        if (spent) {
          settle(this.deps, run, run.currentStage, { type: 'pause', reason: spent });
          return;
        }
        // A gate is a pause by itself; asking before it too would ask twice.
        if (
          stage.pause &&
          stage.kind !== 'gate' &&
          run.state.approvedStage !== run.currentStage &&
          !stageRunsOf(this.deps, run, run.currentStage).some((s) => s.status === 'waiting')
        ) {
          settle(this.deps, run, run.currentStage, {
            type: 'wait',
            on: 'stage',
            reason: `Approve to start ${stageTitle(stage)} (stage ${run.currentStage + 1} of ${stages.length})`,
          });
          return;
        }
        let outcome: Outcome;
        try {
          outcome = await this.runStage({ run, pr, stage, index: run.currentStage });
        } catch (e) {
          if (this.closing) return;
          outcome =
            e instanceof JobCancelled
              ? { type: 'stopped', summary: 'Stopped by you' }
              : { type: 'pause', reason: `${stageTitle(stage)} failed: ${e instanceof Error ? e.message : String(e)}. Resume retries the stage.` };
        }
        if (this.closing || !settle(this.deps, repos.pipelineRuns.get(runId)!, run.currentStage, outcome)) return;
      }
    } finally {
      this.driving.delete(runId);
      this.deps.onChanged();
    }
  }

  private runStage(c: StageCtx): Promise<Outcome> {
    switch (c.stage.kind) {
      case 'review':
        return reviewStage(this.deps, this.checkouts, c);
      case 'apply':
        return applyStage(this.deps, c);
      case 'ci_watch':
        return ciWatchStage(this.deps, c);
      case 'comments':
        return commentsStage(this.deps, c, false);
      case 'gate':
        return gateStage(this.deps, c);
    }
  }

  /** Checkout for repo tools (ToolCtx.runId = stage run id). */
  checkoutFor(stageRunId: string): StageCheckout | null {
    return this.checkouts.get(stageRunId) ?? null;
  }

  /** The github.push executor for pipeline commits (only Proposals calls this; audit-logged). */
  push(stageRunId: string, sha: string, ctx: ExecCtx): Promise<{ branch: string; sha: string }> {
    return pushStageCommit(this.deps, stageRunId, sha, ctx);
  }

  prIdOfStageRun(stageRunId: string): string | null {
    const sr = this.deps.repos.stageRuns.get(stageRunId);
    return sr ? (this.deps.repos.pipelineRuns.get(sr.runId)?.prId ?? null) : null;
  }
}
