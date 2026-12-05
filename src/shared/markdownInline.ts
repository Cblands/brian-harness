/**
 * The inline part of Brian's Markdown: code, bold and links. Text in, tokens out; the renderer turns
 * them into React nodes, so nothing here is ever HTML.
 */
export type InlineToken = { kind: 'text' | 'code' | 'bold'; text: string } | { kind: 'link'; text: string; href: string };

// A link's text holds no `[`: on a run of them every one would otherwise be tried against the rest of the line.
const INLINE = /(`[^`]+`)|(\*\*[^*]+\*\*)|\[([^[\]]{1,500})\]\((https?:\/\/[^)\s]{1,2000})\)/g;

export function inlineTokens(text: string): InlineToken[] {
  const out: InlineToken[] = [];
  let last = 0;
  for (const m of text.matchAll(INLINE)) {
    if (m.index > last) out.push({ kind: 'text', text: text.slice(last, m.index) });
    if (m[1]) out.push({ kind: 'code', text: m[1].slice(1, -1) });
    else if (m[2]) out.push({ kind: 'bold', text: m[2].slice(2, -2) });
    else if (m[3] && m[4]) out.push({ kind: 'link', text: m[3], href: m[4] });
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push({ kind: 'text', text: text.slice(last) });
  return out;
}
