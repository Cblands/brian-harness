/** The brain's settings and status (Settings › Brain). */

export interface BrainSettings {
  /** Raw switch: null = not set (on only when an embedding account is picked). */
  embeddings: boolean | null;
  /** Whether embeddings are in use (the switch, the account and the extension). */
  embeddingsActive: boolean;
  /** An OpenAI-family API-key account; empty = none. */
  embeddingAccountId: string | null;
  /** New conversations start with auto-context on. */
  autoContextDefault: boolean;
  /** Notes added to a prompt at most (≤ 8). */
  contextK: number;
  /** Tokens of notes added to a prompt at most (≤ 4,000). */
  contextMaxTokens: number;
  /** Below this cosine similarity a vector hit isn't relevant enough for auto-context. */
  contextMinSimilarity: number;
}

export const BRAIN_LIMITS = { maxK: 8, maxTokens: 4000 } as const;

export const DEFAULT_BRAIN_SETTINGS: Pick<BrainSettings, 'autoContextDefault' | 'contextK' | 'contextMaxTokens' | 'contextMinSimilarity'> = {
  autoContextDefault: true,
  contextK: 5,
  contextMaxTokens: 3000,
  contextMinSimilarity: 0.35,
};

export interface BrainStatus {
  vector: { available: boolean; version: string | null; error: string | null };
  model: string;
  notes: number;
  embedded: number;
  chunks: number;
  /** A backfill is running (its Processes job id). */
  backfillJobId: string | null;
  /** Last embedding error (cleared by the next success). */
  lastError: string | null;
  countsByKind: Record<string, number>;
}

/** A note Brian could add from data it already has (never created by itself). */
export interface BrainSuggestion {
  key: string;
  kind: 'person' | 'service';
  title: string;
  body: string;
  /** Where it comes from (shown to the user). */
  from: string;
  sourceRef: string | null;
}

/** One retrieval into a prompt, for the Brain view's "Context used" log. */
export interface ContextLogEntry {
  at: number;
  conversationId: string | null;
  messageId: string | null;
  origin: string;
  tokens: number;
  sources: { id: string; kind: string; title: string }[];
}

/** Metrics › Brain. */
export interface BrainMetrics {
  from: number;
  to: number;
  notesByKind: Record<string, number>;
  retrievals: number;
  retrievalsPerDay: number;
  avgTokensInjected: number | null;
  /** Cache reads ÷ all input tokens, every account (null without usage). */
  cacheHitPct: number | null;
  cacheReadTokens: number;
  /** Input-token equivalents saved: 0.9 × reads − 0.25 × writes. */
  tokensSavedByCaching: number;
  /** From Settings › Models prices (input vs cache read/write), when known. */
  usdSavedByCaching: number;
  trimmedTurns: number;
  tokensSavedByTrimming: number;
}
