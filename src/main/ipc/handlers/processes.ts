import { z } from 'zod';
import type { processesRequests } from '@shared/ipc/processes';
import type { AreaHandlers, HandlerDeps } from './deps';

const retryArgs = z.object({
  prId: z.string().min(1),
  accountId: z.string().nullable().optional(),
  providerId: z.string().nullable().optional(),
  modelId: z.string().nullable().optional(),
});

export function processesHandlers(d: HandlerDeps) {
  const { repos } = d;

  return {
    'jobs:list': () => d.jobs.list(),
    'processes:list': (r) => repos.processes.list(r?.limit ?? 200),
    'processes:logs': (r) => repos.processes.logs(r.id, r.afterId ?? 0),
    'processes:retry': (r) => {
      const p = repos.processes.get(r.id);
      if (!p) throw new Error('Process not found');
      if (p.status === 'pending' || p.status === 'running') throw new Error('Still running');
      if (p.kind === 'agent_run') {
        const agentId = (p.args as { agentId?: unknown } | null)?.agentId;
        if (typeof agentId !== 'string') throw new Error('This agent run cannot be retried from here');
        const started = d.agentRunner.run(agentId, { kind: 'manual' });
        if (!started) throw new Error('Not started');
        return started.run.id;
      }
      const a = retryArgs.safeParse(p.args);
      if (!a.success) throw new Error('This process cannot be retried from here; open it and try again');
      const { prId, accountId = null, providerId = null, modelId = null } = a.data;
      switch (p.kind) {
        case 'pr_review':
          return d.reviewer.start(prId, { accountId, providerId, modelId }).review.id;
        case 'comment_review':
          return d.commentReviewer.start(prId, { accountId, providerId, modelId }).review.id;
        case 'conflict_resolution':
          return d.conflictResolver.start(prId, { accountId, modelId }).run.id;
        default:
          throw new Error('This process cannot be retried from here; open it and try again');
      }
    },
    'processes:clearFinished': () => {
      const n = repos.processes.clearFinished();
      d.changed('prs');
      return n;
    },
    'jobs:cancel': (r) => d.jobs.cancel(r.id),
  } satisfies AreaHandlers<typeof processesRequests>;
}
