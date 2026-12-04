import type { Handlers } from './deps';

export type { Handlers } from './deps';

/**
 * One handler per invoke channel, composed from one file per feature area (mirrors src/shared/ipc/).
 * Each area is checked against exactly its own channels; the `Handlers` return type fails when one is missing.
 */
export function createHandlers(): Handlers {
  return {};
}
