import { z } from 'zod';
import { AUTONOMY_LEVELS } from '../autonomy';
import { STAGE_KINDS, type Pipeline, type PipelineRun, type StageRun } from '../pipelines';
import { id, optId } from './common';

const level = z.enum(AUTONOMY_LEVELS);
const pipelineStage = z.object({
  kind: z.enum(STAGE_KINDS),
  personaId: optId,
  providerId: optId,
  accountId: optId,
  modelId: optId,
  autonomyOverride: level.nullable(),
  pause: z.boolean(),
  tools: z.array(z.string().max(200)).max(100),
  skills: z.array(z.string().max(200)).max(100),
  params: z
    .object({
      passes: z
        .array(z.object({ personaId: optId, providerId: optId, accountId: optId, modelId: optId }))
        .max(5)
        .optional(),
      maxPasses: z.number().int().min(1).max(5).optional(),
      stopWhenNoNewConfirmed: z.boolean().optional(),
      validatorOnly: z.boolean().optional(),
      message: z.string().max(500).optional(),
      mergeLevel: level.optional(),
      timeoutMinutes: z.number().int().min(5).max(720).optional(),
    })
    .strict(),
});
const pipelineInput = z.object({
  name: z.string().trim().min(1).max(100),
  stages: z.array(pipelineStage).min(1).max(20),
  maxFixCycles: z.number().int().min(1).max(10),
  autoStart: z.boolean(),
  diversity: z.boolean(),
  budgetUsd: z.number().min(0).max(10_000).nullable(),
});

export const pipelinesRequests = {
  /** Pipelines and the repos they run on. */
  'pipelines:list': z.void(),
  'pipelines:create': pipelineInput,
  'pipelines:update': z.object({ id, patch: pipelineInput.partial() }),
  'pipelines:delete': z.object({ id }),
  'pipelines:setDefault': z.object({ id }),
  /** Pipeline runs on one PR (newest first) with their stage runs. */
  'pipelineRuns:forPr': z.object({ prId: z.string().min(1) }),
  /** Start a pipeline on my PR; pipelineId omitted = the repo's pipeline (or the default). */
  'pipelineRuns:start': z.object({ prId: z.string().min(1), pipelineId: id.nullable().optional() }),
  'pipelineRuns:approve': z.object({ runId: id }),
  'pipelineRuns:pause': z.object({ runId: id }),
  'pipelineRuns:resume': z.object({ runId: id }),
  'pipelineRuns:stop': z.object({ runId: id }),
} as const;

export interface PipelinesResponses {
  'pipelines:list': Pipeline[];
  'pipelines:create': Pipeline;
  'pipelines:update': Pipeline;
  'pipelines:delete': void;
  'pipelines:setDefault': Pipeline[];
  'pipelineRuns:forPr': { runs: PipelineRun[]; stageRuns: Record<string, StageRun[]> };
  'pipelineRuns:start': PipelineRun;
  'pipelineRuns:approve': PipelineRun;
  'pipelineRuns:pause': PipelineRun;
  'pipelineRuns:resume': PipelineRun;
  'pipelineRuns:stop': PipelineRun;
}

export interface PipelinesPushes {
  /** Pipeline runs or stage runs changed. */
  'pipelines:changed': void;
}
