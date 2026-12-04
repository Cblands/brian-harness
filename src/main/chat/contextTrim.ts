import type { TranscriptTurn } from '../backends/types';

/** The newest messages are never dropped (three exchanges). */
export const KEEP_LAST = 6;
/** When trimming, cut down to this share of the budget, so the cut (and the cache) doesn't move every turn. */
export const TRIM_TARGET = 0.8;

/** Rough token count (about 3.5 characters a token, rounded up: errs toward trimming). */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 3.5);
}

/** Room a model needs for its answer: its max_tokens when known (else 64k), at most a quarter of the window. */
export function outputReserve(contextWindow: number, maxOutputTokens: number | null): number {
  return Math.min(maxOutputTokens ?? 64_000, Math.floor(contextWindow / 4));
}

export interface TrimResult {
  history: TranscriptTurn[];
  /** Messages left out (0 = untouched). */
  omitted: number;
  /** Estimated tokens left out. */
  omittedTokens: number;
}

/**
 * Drops the oldest middle messages until the request fits `budget` tokens. The first exchange
 * (often the task) and the last KEEP_LAST messages stay; the system prompt isn't in `history`
 * and is never touched. Messages go in user/assistant pairs so roles keep alternating, and the
 * first message after the gap says what was left out.
 *
 * `fixedTokens` is everything else in the request (system, tools, the new prompt). `scale`
 * corrects the character heuristic when an exact count is known (exact / estimated).
 */
export function trimHistory(history: TranscriptTurn[], opts: { budget: number; fixedTokens: number; scale?: number }): TrimResult {
  const scale = opts.scale && opts.scale > 0 ? opts.scale : 1;
  const cost = history.map((t) => estimateTokens(t.text) * scale);
  const total = opts.fixedTokens + cost.reduce((a, b) => a + b, 0);
  if (total <= opts.budget) return { history, omitted: 0, omittedTokens: 0 };
  const head = Math.min(2, history.length);
  const lastDroppable = history.length - KEEP_LAST; // exclusive
  let excess = total - opts.budget * TRIM_TARGET;
  let end = head;
  while (end + 1 < lastDroppable && excess > 0) {
    excess -= cost[end]! + cost[end + 1]!;
    end += 2;
  }
  const omitted = end - head;
  if (omitted === 0) return { history, omitted: 0, omittedTokens: 0 };
  const omittedTokens = Math.round(cost.slice(head, end).reduce((a, b) => a + b, 0));
  const kept = history.slice(end);
  const first = kept[0]!;
  return {
    history: [...history.slice(0, head), { ...first, text: `[earlier turns omitted: ${omitted} messages]\n\n${first.text}` }, ...kept.slice(1)],
    omitted,
    omittedTokens,
  };
}
