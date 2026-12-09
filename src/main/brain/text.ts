/** Text helpers for the brain's retrieval: chunking, redaction of notes, keywords. */
import { redactSecrets } from '@shared/redact';

/** About 3.5 characters a token (the same heuristic as context trimming). */
const CHARS_PER_TOKEN = 3.5;
export const CHUNK_TOKENS = 1500;
export const CHUNK_OVERLAP_TOKENS = 150;

/**
 * Splits a note into chunks of at most CHUNK_TOKENS (estimated) with some overlap, cutting at
 * paragraph or line breaks where possible. Short notes are one chunk.
 */
export function chunkText(text: string, maxTokens = CHUNK_TOKENS, overlapTokens = CHUNK_OVERLAP_TOKENS): string[] {
  const max = Math.floor(maxTokens * CHARS_PER_TOKEN);
  const overlap = Math.floor(overlapTokens * CHARS_PER_TOKEN);
  if (text.length <= max) return [text];
  const out: string[] = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(text.length, start + max);
    if (end < text.length) {
      const window = text.slice(start + Math.floor(max / 2), end);
      const cut = Math.max(window.lastIndexOf('\n\n'), window.lastIndexOf('\n'));
      if (cut > 0) end = start + Math.floor(max / 2) + cut;
    }
    out.push(text.slice(start, end));
    if (end >= text.length) break;
    start = Math.max(end - overlap, start + 1);
  }
  return out;
}

/**
 * Notes that are mostly about source code. Their `name: value` pairs are code (`password: string`),
 * so only tokens with a known shape are replaced in them; every other note gets the full redaction.
 */
const CODE_NOTE_KINDS = new Set([
  'review',
  'validation',
  'apply_report',
  'comment_review',
  'conflict_resolution',
  'fix_plan',
  'fix_report',
  'issue_plan',
  'issue_report',
  'exemplar',
]);

/** A note's text with secret-looking strings replaced, for storing a model's note and for sending any note on. */
export function redactNote(kind: string, text: string): string {
  return redactSecrets(text, { code: CODE_NOTE_KINDS.has(kind) });
}

const STOPWORDS = new Set(
  (
    'a about above after again against all also am an and any are as at be because been before being below between both but by can could did do does doing down during each few for ' +
    'from further had has have having he her here hers herself him himself his how i if in into is it its itself just let me more most my myself no nor not now of off on once only or ' +
    'other our ours ourselves out over own same she should so some such than that the their theirs them themselves then there these they this those through to too under until up ' +
    'very was we were what when where which while who whom why will with would you your yours yourself yourselves please thanks thank hi hello hey ok okay yes yeah tell show give ' +
    'make get got want need know think look use using used like help explain write could would should might much many one two new way thing things something anything today'
  ).split(' '),
);

/** Salient words of a prompt, for an OR full-text query (auto-context). Longest first, at most `max`. */
export function keywords(text: string, max = 12): string[] {
  const seen = new Set<string>();
  for (const raw of text.toLowerCase().split(/[^\p{L}\p{N}_.-]+/u)) {
    const w = raw.replace(/^[.-]+|[.-]+$/g, '');
    if (w.length < 3 || STOPWORDS.has(w) || /^\d+$/.test(w)) continue;
    seen.add(w);
  }
  return [...seen].sort((a, b) => b.length - a.length).slice(0, max);
}

/** An FTS5 query matching any of the words (each quoted; prefix match on all). */
export function anyOfQuery(words: string[]): string | null {
  const terms = words.map((w) => w.replace(/"/g, '')).filter(Boolean);
  return terms.length ? terms.map((t) => `"${t}"*`).join(' OR ') : null;
}

/** How many of the words appear in the text (case-insensitive, as prefixes of a word). */
export function keywordHits(words: string[], text: string): number {
  const hay = text.toLowerCase();
  return words.filter((w) => new RegExp(`(^|[^\\p{L}\\p{N}_])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'u').test(hay)).length;
}

export function estimateTokens(text: string): number {
  return Math.ceil(text.length / CHARS_PER_TOKEN);
}
