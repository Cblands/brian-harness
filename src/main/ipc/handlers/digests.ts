import type { digestsRequests } from '@shared/ipc/digests';
import type { AreaHandlers, HandlerDeps } from './deps';

export function digestsHandlers(d: HandlerDeps) {
  return {
    'brain:digests': () => d.digests.list(),
    'brain:refreshDigest': (r) => d.digests.refresh(r.scope),
  } satisfies AreaHandlers<typeof digestsRequests>;
}
