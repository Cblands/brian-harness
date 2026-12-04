import { Orchestrator } from '../chat/orchestrator';
import type { NotificationCenter } from '../inbox/notifications';
import { AccountsService } from '../providers/accounts';
import type { Core } from './context';

/** Provider accounts. */
export function wireAccounts(d: { core: Core }) {
  const { repos, registry, secrets, ctx, changed } = d.core;

  const accounts = new AccountsService(repos, registry, secrets, ctx, () => changed('accounts'));

  return { accounts };
}

/** The chat orchestrator: every turn runs through it. */
export function wireOrchestrator(d: { core: Core; notifier: NotificationCenter }): Orchestrator {
  const { repos, registry, secrets, push, tracker, changed } = d.core;
  const { notifier } = d;

  const orchestrator = new Orchestrator({
    repos,
    registry,
    secrets,
    notifier,
    emit: (turnId, conversationId, messageId, event) => push.chatEvent(turnId, conversationId, messageId, event),
    tracker,
    onTurnFinished: () => {
      changed('usage');
      changed('accounts');
      changed('conversations');
    },
  });

  return orchestrator;
}
