import type { HandlerDeps } from './deps';

/** The helper closures several areas share, built once from the deps. */
export function createHelpers(d: HandlerDeps) {
  const allocateCliDir = (a: { id: string; provider: string }) => `${d.ctx.userDataDir}/${a.provider === 'anthropic' ? 'claude' : 'codex'}-accounts/${a.id}`;

  return { allocateCliDir };
}

export type Helpers = ReturnType<typeof createHelpers>;
