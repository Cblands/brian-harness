import { accountsHandlers } from './accounts';
import { appHandlers } from './app';
import { chatHandlers } from './chat';
import type { HandlerDeps, Handlers } from './deps';
import { createHelpers } from './helpers';
import { inboxHandlers } from './inbox';
import { metricsHandlers } from './metrics';
import { modelsHandlers } from './models';
import { settingsHandlers } from './settings';
import { setupHandlers } from './setup';
import { usageHandlers } from './usage';

export type { HandlerDeps, Handlers } from './deps';

/**
 * One handler per invoke channel, composed from one file per feature area (mirrors src/shared/ipc/).
 * Each area is checked against exactly its own channels; the `Handlers` return type fails when one is missing.
 */
export function createHandlers(d: HandlerDeps): Handlers {
  const h = createHelpers(d);
  return {
    ...accountsHandlers(d, h),
    ...appHandlers(d),
    ...chatHandlers(d),
    ...inboxHandlers(d),
    ...metricsHandlers(d),
    ...modelsHandlers(d),
    ...settingsHandlers(d),
    ...setupHandlers(d, h),
    ...usageHandlers(d),
  };
}
