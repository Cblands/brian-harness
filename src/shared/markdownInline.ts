/**
 * The inline part of Brian's Markdown: code, bold and links. Text in, tokens out; the renderer turns
 * them into React nodes, so nothing here is ever HTML.
 */
export type InlineToken =
  | { kind: 'text' | 'code' | 'bold'; text: string }
  | {
      kind: 'link';
      text: string;
      href: string;
      /** The host the link goes to, when its text names another address. Shown next to it. */
      goesTo: string | null;
    };

// A link's text holds no `[`: on a run of them every one would otherwise be tried against the rest of the line.
const INLINE = /(`[^`]+`)|(\*\*[^*]+\*\*)|\[([^[\]]{1,500})\]\((https?:\/\/[^)\s]{1,2000})\)/g;
/** Something in a link's text that reads as an address: `acme.test`, `https://acme.test/x`. */
const NAMED_HOST = /(?:[a-z0-9-]+\.)+[a-z]{2,}/gi;

/**
 * The host to show beside a link: the real one, when the link's text names an address that is not it.
 * `[github.com/login](https://attacker.example/login)` reads as GitHub and goes elsewhere; the text
 * comes from a model, a pull request or a web page, and a click opens the browser.
 */
export function misleadingLinkHost(text: string, href: string): string | null {
  let host: string;
  try {
    host = new URL(href).host.toLowerCase();
  } catch {
    return null;
  }
  const named = text.toLowerCase().match(NAMED_HOST) ?? [];
  // A name that is the host, or a domain the host is under, is honest: `acme.test` for `docs.acme.test`.
  return named.some((n) => host !== n && !host.endsWith(`.${n}`)) ? host : null;
}

export function inlineTokens(text: string): InlineToken[] {
  const out: InlineToken[] = [];
  let last = 0;
  for (const m of text.matchAll(INLINE)) {
    if (m.index > last) out.push({ kind: 'text', text: text.slice(last, m.index) });
    if (m[1]) out.push({ kind: 'code', text: m[1].slice(1, -1) });
    else if (m[2]) out.push({ kind: 'bold', text: m[2].slice(2, -2) });
    else if (m[3] && m[4]) out.push({ kind: 'link', text: m[3], href: m[4], goesTo: misleadingLinkHost(m[3], m[4]) });
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push({ kind: 'text', text: text.slice(last) });
  return out;
}
