import type { inboxRequests } from '@shared/ipc/inbox';
import type { AreaHandlers, HandlerDeps } from './deps';

export function inboxHandlers(d: HandlerDeps) {
  return {
    'inbox:list': () => d.inbox.list(),
    'inbox:count': () => d.inbox.count(),
    'inbox:resolve': (r) => d.inbox.resolve(r.id),
    'inbox:resolveMany': (r) => d.inbox.resolveMany(r.ids),
  } satisfies AreaHandlers<typeof inboxRequests>;
}
