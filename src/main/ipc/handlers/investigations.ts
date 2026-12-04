import type { investigationsRequests } from '@shared/ipc/investigations';
import type { AreaHandlers, HandlerDeps } from './deps';

export function investigationsHandlers(d: HandlerDeps) {
  return {
    'alerts:investigate': (r) => {
      const def = d.investigator.agentChoice();
      const picked = r.accountId !== undefined || r.modelId !== undefined || r.providerId !== undefined;
      return d.investigator.start(r.id, {
        trigger: 'manual',
        accountId: picked ? (r.accountId ?? null) : def.accountId,
        providerId: picked ? (r.providerId ?? null) : def.providerId,
        modelId: picked ? (r.modelId ?? null) : def.modelId,
        // Proposals from a run you started still come from the model: they are agent proposals, never trusted.
        agent: { id: def.agent?.id ?? 'investigator', trusted: false },
      }).investigation!;
    },
  } satisfies AreaHandlers<typeof investigationsRequests>;
}
