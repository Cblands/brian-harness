import type Anthropic from '@anthropic-ai/sdk';

/**
 * Anthropic prompt caching. The prompt renders tools → system → messages and the
 * cache is a byte-exact prefix match, so Brian keeps everything before the last breakpoint
 * stable: the system prompt (base, profile, persona, conversation context) never carries
 * per-turn data, and retrieved notes are a separate block after the prompt's breakpoint.
 *
 * Breakpoints (at most 4 per request):
 *  1. the system block, which caches the tools with it;
 *  2. an anchor in the older history that only moves every ANCHOR_EVERY messages, so a long
 *     conversation keeps a read point even when the newest turns change;
 *  3. this turn's prompt (its own text, not the retrieved notes after it): the next turn replays
 *     the same text, so it reads everything up to here;
 *  4. inside a tool loop, the newest tool-result message, so each step reads the step before.
 */
export const ANCHOR_EVERY = 8;

const EPHEMERAL = { type: 'ephemeral' } as const;

export function cachedSystem(system: string | null): Anthropic.Beta.BetaTextBlockParam[] | undefined {
  return system ? [{ type: 'text', text: system, cache_control: EPHEMERAL }] : undefined;
}

/**
 * Message indices that get a breakpoint. `historyLen` is how many messages were replayed from
 * earlier turns (the prompt is at index historyLen); `total` is the current message count.
 */
export function breakpointIndices(historyLen: number, total: number): number[] {
  const out = new Set<number>();
  const anchor = Math.floor(historyLen / ANCHOR_EVERY) * ANCHOR_EVERY - 1;
  if (anchor >= 0) out.add(anchor);
  if (total > historyLen) out.add(historyLen);
  if (total - 1 > historyLen) out.add(total - 1);
  return [...out].sort((a, b) => a - b);
}

/**
 * A copy of `messages` with cache_control on the chosen messages: the prompt's first block (its
 * own text; a context block may follow), otherwise the last block. The input is never mutated:
 * the loop appends to it between steps and markers must not pile up.
 */
export function withBreakpoints(messages: Anthropic.Beta.BetaMessageParam[], historyLen: number): Anthropic.Beta.BetaMessageParam[] {
  const marks = new Set(breakpointIndices(historyLen, messages.length));
  return messages.map((m, i) => (marks.has(i) ? (i === historyLen ? markFirst(m) : markLast(m)) : m));
}

function markFirst(m: Anthropic.Beta.BetaMessageParam): Anthropic.Beta.BetaMessageParam {
  if (typeof m.content === 'string') return { ...m, content: [{ type: 'text', text: m.content, cache_control: EPHEMERAL }] };
  const [first, ...rest] = m.content;
  return first ? { ...m, content: [{ ...first, cache_control: EPHEMERAL } as Anthropic.Beta.BetaContentBlockParam, ...rest] } : m;
}

function markLast(m: Anthropic.Beta.BetaMessageParam): Anthropic.Beta.BetaMessageParam {
  if (typeof m.content === 'string') return { ...m, content: [{ type: 'text', text: m.content, cache_control: EPHEMERAL }] };
  const blocks = [...m.content];
  // Thinking blocks can't carry cache_control; mark the last block that can.
  for (let i = blocks.length - 1; i >= 0; i--) {
    const b = blocks[i]!;
    if (b.type === 'thinking' || b.type === 'redacted_thinking') continue;
    blocks[i] = { ...b, cache_control: EPHEMERAL } as Anthropic.Beta.BetaContentBlockParam;
    return { ...m, content: blocks };
  }
  return m;
}
