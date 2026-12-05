import type { retentionRequests } from '@shared/ipc/retention';
import type { AreaHandlers, HandlerDeps } from './deps';

export function retentionHandlers(d: HandlerDeps) {
  return {
    'retention:get': () => d.retention.info(),
    'retention:set': (r) => d.retention.setDays(r.days),
  } satisfies AreaHandlers<typeof retentionRequests>;
}
