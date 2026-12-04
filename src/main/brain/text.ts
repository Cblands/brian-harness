/** Text helpers for the brain's retrieval: chunking, secret redaction, keywords. */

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
 * Secret-looking strings are replaced before anything is embedded (notes and queries), so they
 * never leave the Mac through the embedding account even when a note quotes one by accident.
 */
const SECRET_PATTERNS: RegExp[] = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
  /\b(sk-(?:ant-|proj-|admin-)?[A-Za-z0-9_-]{16,})\b/g,
  /\b(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g,
  /\b(AKIA|ASIA)[A-Z0-9]{16}\b/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g,
  /\bAIza[0-9A-Za-z_-]{30,}\b/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
  /\b(NRAK-[A-Z0-9]{20,})\b/g,
  /((?:password|passwd|secret|token|api[_-]?key|authorization)\s*[:=]\s*)("[^"\n]{6,}"|'[^'\n]{6,}'|[^\s,;]{6,})/gi,
];

export function redactSecrets(text: string): string {
  let out = text;
  for (const re of SECRET_PATTERNS) {
    out = out.replace(re, (m, ...groups: unknown[]) => {
      // key: value patterns keep the key.
      const lead = typeof groups[0] === 'string' && /[:=]\s*$/.test(groups[0]) ? groups[0] : '';
      return `${lead}[redacted]`;
    });
  }
  return out;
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
