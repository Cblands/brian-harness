import type { appRequests } from '@shared/ipc/app';
import type { AreaHandlers, HandlerDeps } from './deps';

export function appHandlers(d: HandlerDeps) {
  return {
    'backends:status': () => d.registry.status(),
  } satisfies AreaHandlers<typeof appRequests>;
}
