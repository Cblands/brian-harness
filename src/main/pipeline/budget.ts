import type { PipelineEngineDeps } from './types';

/**
 * Why a run may not start another model run: its recorded spend has reached its pipeline's budget.
 * Null while there is room, or no budget. Asked before each stage, before each pass of a review
 * stage and before a comments pass that a new comment starts. A model run that has begun is not
 * interrupted, so a run can go over by the cost of one.
 *
 * Both numbers are read when asked. The spend, because a stage adds to it while it runs. The
 * budget, from the pipeline as it is now and not from the copy the run took when it started: the
 * way out of this pause is to raise the budget, which is done on the pipeline. A run whose
 * pipeline was deleted keeps the budget it started with.
 */
export function overBudget(deps: Pick<PipelineEngineDeps, 'repos'>, runId: string): string | null {
  const run = deps.repos.pipelineRuns.get(runId);
  if (!run) return null;
  const pipeline = run.pipelineId ? deps.repos.pipelines.get(run.pipelineId) : null;
  const budget = pipeline ? pipeline.budgetUsd : run.pipeline.budgetUsd;
  if (budget === null || run.costUsd < budget) return null;
  return `Budget reached: $${run.costUsd.toFixed(2)} of $${budget.toFixed(2)}. Raise it in the pipeline, then Resume.`;
}
