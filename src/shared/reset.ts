/** Settings › General › Danger zone: the lighter clears and their typed confirmations. */
export const CLEAR_KINDS = ['credentials', 'brain', 'chats', 'metrics'] as const;
export type ClearKind = (typeof CLEAR_KINDS)[number];

export interface ClearResult {
  what: ClearKind;
  counts: Record<string, number>;
}

export const RESET_WORD = 'RESET';
export const CLEAR_WORD = 'CLEAR';
/** Reset and restart unlocks this long after the second dialog opens. */
export const RESET_DELAY_MS = 5000;
