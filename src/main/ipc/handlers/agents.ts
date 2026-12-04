import type { agentsRequests } from '@shared/ipc/agents';
import { validateTrigger } from '../../agents/scheduler';
import type { AreaHandlers, HandlerDeps } from './deps';

export function agentsHandlers(d: HandlerDeps) {
  const { repos } = d;

  return {
    'agents:list': () => repos.agents.list(),
    'agents:get': (r) => {
      const agent = repos.agents.get(r.id);
      if (!agent) throw new Error('Unknown agent');
      return { agent, runs: repos.agentRuns.list({ agentId: r.id, limit: 50 }) };
    },
    'agents:create': (r) => {
      validateTrigger(r.trigger);
      const a = repos.agents.create(r);
      d.agentScheduler.reschedule(a.id);
      d.agentsChanged();
      return repos.agents.get(a.id)!;
    },
    'agents:update': (r) => {
      if (r.patch.trigger) validateTrigger(r.patch.trigger);
      repos.agents.update(r.id, r.patch);
      d.agentScheduler.reschedule(r.id);
      d.agentsChanged();
      return repos.agents.get(r.id)!;
    },
    'agents:delete': (r) => {
      repos.agents.delete(r.id);
      d.agentScheduler.reschedule(r.id);
      d.agentsChanged();
    },
    'agents:runNow': (r) => {
      const started = d.agentRunner.run(r.id, { kind: 'manual' });
      if (!started) throw new Error('Not started');
      return started.run;
    },
    'agents:runs': (r) => repos.agentRuns.list({ agentId: r?.agentId, limit: r?.limit }),
  } satisfies AreaHandlers<typeof agentsRequests>;
}
