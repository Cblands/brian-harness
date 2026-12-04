/**
 * The last fenced block tagged `tag` whose content is JSON. Models put Markdown (including ```
 * code fences) inside JSON strings, so the block doesn't end at the first ``` after it: each
 * closing fence is tried until the content parses. Returns the parsed value, the block's span,
 * or the parse error of the longest candidate.
 */
export function lastFencedJson(
  text: string,
  tag: string,
): { value: unknown; start: number; end: number; error: null } | { value: null; start: number; end: number; error: string } | null {
  const open = new RegExp('```' + tag + '[^\\n]*\\n', 'g');
  let m: RegExpExecArray | null;
  let last: RegExpExecArray | null = null;
  while ((m = open.exec(text))) last = m;
  if (!last) return null;
  const from = last.index + last[0].length;
  let error = 'no closing ```';
  let lastEnd = text.length;
  for (let i = text.indexOf('```', from); i >= 0; i = text.indexOf('```', i + 3)) {
    try {
      return { value: JSON.parse(text.slice(from, i)), start: last.index, end: i + 3, error: null };
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
      lastEnd = i + 3;
    }
  }
  return { value: null, start: last.index, end: lastEnd, error };
}

/**
 * A reply split at its last `tag` block, for parsers that keep the text around it: `doc` is the
 * reply without the block (trimmed), `block` its JSON or the reason it could not be read. No
 * block, or one that never closes (a reply cut short), leaves the reply whole.
 */
export function splitFencedJson(text: string, tag: string): { doc: string; block: { value: unknown; error: null } | { value: null; error: string } | null } {
  const f = lastFencedJson(text, tag);
  if (!f || text.indexOf('```', text.indexOf('\n', f.start) + 1) < 0) return { doc: text.trim(), block: null };
  const doc = (text.slice(0, f.start) + text.slice(f.end)).trim();
  return { doc, block: f.error === null ? { value: f.value, error: null } : { value: null, error: f.error } };
}
