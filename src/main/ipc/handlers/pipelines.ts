import type { pipelinesRequests } from '@shared/ipc/pipelines';
import type { AreaHandlers, HandlerDeps } from './deps';

export function pipelinesHandlers(d: HandlerDeps) {
  const { repos } = d;

  return {
    'pipelines:list': () => repos.pipelines.list(),
    'pipelines:create': (r) => repos.pipelines.create(r),
    'pipelines:update': (r) => repos.pipelines.update(r.id, r.patch),
    'pipelines:delete': (r) => repos.pipelines.delete(r.id),
    'pipelines:setDefault': (r) => {
      repos.pipelines.setDefault(r.id);
      return repos.pipelines.list();
    },
    'pipelineRuns:forPr': (r) => {
      const runs = repos.pipelineRuns.forPr(r.prId);
      return { runs, stageRuns: Object.fromEntries(runs.map((x) => [x.id, repos.stageRuns.forRun(x.id)])) };
    },
    'pipelineRuns:start': (r) => d.pipeline.startRun(r.prId, r.pipelineId ?? null),
    'pipelineRuns:approve': (r) => d.pipeline.approve(r.runId),
    'pipelineRuns:pause': (r) => d.pipeline.pause(r.runId),
    'pipelineRuns:resume': (r) => d.pipeline.resume(r.runId),
    'pipelineRuns:stop': (r) => d.pipeline.stop(r.runId),
  } satisfies AreaHandlers<typeof pipelinesRequests>;
}
