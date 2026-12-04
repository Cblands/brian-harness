import type { discussionsRequests } from '@shared/ipc/discussions';
import type { AreaHandlers, HandlerDeps } from './deps';

export function discussionsHandlers(d: HandlerDeps) {
  return {
    'discussions:open': async (r) => {
      const out = await d.discussions.open(r.kind, r.refId);
      d.changed('conversations');
      return out;
    },
    'discussions:find': (r) => d.discussions.find(r.kind, r.refId),
    'discussions:forConversation': (r) => d.discussions.forConversation(r.conversationId),
    'discussions:update': (r) => d.discussions.updateFindings(r.id),
  } satisfies AreaHandlers<typeof discussionsRequests>;
}
