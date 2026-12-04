import { Orchestrator } from '../chat/orchestrator';
import type { Core } from './context';

/** The chat orchestrator: every turn runs through it. */
export function wireOrchestrator(d: { core: Core }): Orchestrator {
  const { repos, registry, secrets, push, changed } = d.core;

  const orchestrator = new Orchestrator({
    repos,
    registry,
    secrets,
    emit: (turnId, conversationId, messageId, event) => push.chatEvent(turnId, conversationId, messageId, event),
    onTurnFinished: () => {
      changed('usage');
      changed('accounts');
      changed('conversations');
    },
  });

  return orchestrator;
}
