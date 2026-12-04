import { stageTitle, type StageRun } from '@shared/pipelines';
import type { Repos } from '../db/repos/index';
import type { JobHandle } from '../jobs/jobs';
import type { ModelChoice } from './choose';
import type { PipelineEngineDeps, StageCtx } from './types';

/** A new stage run with its `pipeline_stage` job (so Processes shows and can stop it). */
export function beginStageRun(
  deps: PipelineEngineDeps,
  c: StageCtx,
  o: { pass?: number; choice?: ModelChoice | null; queued: boolean; label?: string },
): { sr: StageRun; job: JobHandle } {
  const { repos } = deps;
  const sr = repos.stageRuns.create({
    runId: c.run.id,
    stageIndex: c.index,
    stageKind: c.stage.kind,
    pass: o.pass ?? 1,
    cycle: c.run.cycle,
    providerId: o.choice?.providerId ?? null,
    accountId: o.choice?.accountId ?? null,
    modelId: o.choice?.modelId ?? null,
    choice: o.choice?.how ?? null,
  });
  const job = deps.jobs.start({
    id: sr.id,
    kind: 'pipeline_stage',
    prId: c.pr.id,
    title: `${o.label ?? stageTitle(c.stage)}${(o.pass ?? 1) > 1 ? ` pass ${o.pass}` : ''} · ${c.pr.repo}#${c.pr.number}`,
    detail: `${c.run.pipeline.name} · stage ${c.index + 1} of ${c.run.pipeline.stages.length}${c.run.cycle ? ` · fix cycle ${c.run.cycle + 1}` : ''}`,
    target: { view: 'prs', prId: c.pr.id },
    queued: o.queued,
    accountId: o.choice?.accountId ?? null,
    modelId: o.choice?.modelId ?? null,
  });
  if (o.choice) job.log(`Model: ${o.choice.providerId ?? 'auto'} · ${o.choice.modelId ?? 'default model'} (${o.choice.how})`);
  deps.onChanged();
  return { sr, job };
}

/** Closes a stage run and its job, and tracks the stage. */
export function endStageRun(
  deps: PipelineEngineDeps,
  sr: StageRun,
  job: JobHandle,
  patch: Parameters<Repos['stageRuns']['update']>[1],
  error?: string | null,
): StageRun {
  const done = deps.repos.stageRuns.update(sr.id, { finishedAt: Date.now(), ...patch });
  job.end({ error: error ?? null });
  deps.tracker?.track('pipeline_stage', {
    refKind: 'pr',
    refId: deps.repos.pipelineRuns.get(sr.runId)?.prId ?? null,
    accountId: done.accountId,
    modelId: done.modelId,
    meta: { runId: sr.runId, kind: sr.stageKind, pass: sr.pass, cycle: sr.cycle, status: done.status, costUsd: done.costUsd, providerId: done.providerId },
  });
  deps.onChanged();
  return done;
}

export function addCost(deps: PipelineEngineDeps, sr: StageRun, usd: number): void {
  if (!usd) return;
  deps.repos.stageRuns.addCost(sr.id, usd);
  deps.repos.pipelineRuns.addCost(sr.runId, usd);
}
