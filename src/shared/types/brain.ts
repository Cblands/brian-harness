export type BrainTab = 'search' | 'notes' | 'profile' | 'digests' | 'context' | 'suggestions';

/** One note retrieved into a turn's prompt. */
export interface ContextSource {
  id: string;
  kind: string;
  title: string;
  tokens: number;
}

/**
 * Kinds of brain note. Written by Brian: review, comment_review, conflict_resolution, validation,
 * apply_report, ci_failure, and investigation (on-call reports). Also writable by
 * models through brain_put: note, person, service, decision, investigation.
 */
export const BRAIN_PUT_KINDS = ['note', 'person', 'service', 'decision', 'investigation'] as const;
/** Kinds a person writes or edits in the Brain view. */
export const BRAIN_EDIT_KINDS = ['note', 'person', 'service', 'decision', 'exemplar', 'episodic'] as const;

/** A hybrid brain search hit: FTS5 BM25 and vector cosine, fused by reciprocal rank. */
export interface BrainHit {
  id: string;
  kind: string;
  title: string;
  snippet: string;
  /** Fused score (higher is better; only comparable within one search). */
  score: number;
  sourceRef: string | null;
  updatedAt: number;
  /** Cosine similarity of the best chunk, when vectors took part. */
  similarity: number | null;
  /** Rank in the full-text list (1-based), when it matched. */
  ftsRank: number | null;
  /** Query keywords found in the note (auto-context relevance). */
  keywordHits: number;
  /** Best-matching chunk, when vectors found it. */
  chunk: number | null;
}

export interface BrainNote {
  id: string;
  kind: string;
  title: string;
  body: string;
  sourceRef: string | null;
  /** repo:<slug>, alert:<runbook id> or agent:<id> (episodic notes and exemplars). */
  scope?: string | null;
  /** `model`: written by a model and not read by the user since. `user`: written or saved by the user in the Brain tab. */
  writtenBy: 'user' | 'model';
  createdAt: number;
  updatedAt: number;
}
