import type { consolidationRequests } from '@shared/ipc/consolidation';
import { CONSOLIDATION_SEED } from '../../brain/agents';
import type { AreaHandlers, HandlerDeps } from './deps';

export function consolidationHandlers(d: HandlerDeps) {
  const { repos } = d;

  return {
    'brain:profileSuggestions': () => d.consolidator.suggestions(),
    'brain:applyProfileSuggestion': (r) => {
      d.consolidator.apply(r.id, { text: r.text, section: r.section });
      d.changed('conversations');
      return d.consolidator.suggestions();
    },
    'brain:dismissProfileSuggestion': (r) => {
      d.consolidator.dismiss(r.id);
      return d.consolidator.suggestions();
    },
    'brain:consolidateNow': () => {
      const agent = repos.agents.bySeedKey(CONSOLIDATION_SEED);
      if (!agent) throw new Error('The Nightly consolidation agent was deleted');
      const started = d.agentRunner.run(agent.id, { kind: 'manual' });
      d.agentsChanged();
      return { runId: started?.run.id ?? null };
    },
  } satisfies AreaHandlers<typeof consolidationRequests>;
}
