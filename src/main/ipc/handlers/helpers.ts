import type { HandlerDeps } from './deps';

/** The helper closures several areas share, built once from the deps. */
export function createHelpers(d: HandlerDeps) {
  const { repos } = d;
  const allocateCliDir = (a: { id: string; provider: string }) => `${d.ctx.userDataDir}/${a.provider === 'anthropic' ? 'claude' : 'codex'}-accounts/${a.id}`;
  /** The undecided proposal for a source (e.g. a review's pending post), if any. */
  const openProposal = (sourceKind: string, sourceId: string) => repos.proposals.list({ status: 'proposed', sourceKind, sourceId, limit: 1 })[0] ?? null;

  return { allocateCliDir, openProposal };
}

export type Helpers = ReturnType<typeof createHelpers>;
