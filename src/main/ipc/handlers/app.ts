import type { appRequests } from '@shared/ipc/app';
import type { AreaHandlers, HandlerDeps } from './deps';

export function appHandlers(d: HandlerDeps) {
  return {
    'backends:status': () => d.registry.status(),
    'app:openMain': (r) => d.openMain(r?.target),
    'app:hidePopover': () => d.hidePopover(),
  } satisfies AreaHandlers<typeof appRequests>;
}
