import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { Readability } from '@mozilla/readability';
import { parseHTML } from 'linkedom';

export const WEB_FETCH_MAX_CHARS = 50_000;
const MAX_REDIRECTS = 5;
const TIMEOUT_MS = 20_000;
const MAX_BYTES = 5 * 1024 * 1024;

/** Loopback, private, link-local, CGNAT, multicast and other non-public addresses (v4 and v6). */
export function isPrivateAddress(ip: string): boolean {
  const v4 = ip.startsWith('::ffff:') ? ip.slice(7) : ip;
  if (isIP(v4) === 4) {
    const [a, b] = v4.split('.').map(Number) as [number, number];
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 192 && b === 0) ||
      (a === 198 && (b === 18 || b === 19)) ||
      a >= 224
    );
  }
  const x = ip.toLowerCase();
  return (
    x === '::' ||
    x === '::1' ||
    x.startsWith('fc') ||
    x.startsWith('fd') ||
    x.startsWith('fe8') ||
    x.startsWith('fe9') ||
    x.startsWith('fea') ||
    x.startsWith('feb') ||
    x.startsWith('ff')
  );
}

/** Throws unless the URL is http(s) and every address its host resolves to is public. */
export async function assertPublicUrl(raw: string, resolve: typeof lookup = lookup): Promise<URL> {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new Error(`Not a URL: ${raw}`);
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('Only http and https URLs can be fetched');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal'))
    throw new Error('Private hosts cannot be fetched');
  const addrs = isIP(host) ? [{ address: host }] : await resolve(host, { all: true });
  if (!addrs.length || addrs.some((a) => isPrivateAddress(a.address))) throw new Error('Private network addresses cannot be fetched');
  return u;
}

/** Readable text of an HTML page (Readability, falling back to stripped text). */
export function extractReadable(html: string, url: string): { title: string; text: string } {
  try {
    const { document } = parseHTML(html);
    const article = new Readability(document as unknown as Document, { charThreshold: 200 }).parse();
    if (article?.textContent?.trim()) return { title: article.title ?? '', text: tidy(article.textContent) };
    return { title: document.title ?? '', text: tidy(document.body?.textContent ?? '') };
  } catch {
    return { title: url, text: tidy(html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' ')) };
  }
}

function tidy(s: string): string {
  return s
    .replace(/[ \t\f\v\r]+/g, ' ')
    .replace(/\n\s*\n\s*/g, '\n\n')
    .trim();
}

/**
 * The web_fetch tool: http(s) only, no private addresses (checked on every redirect hop),
 * readability-extracted text for HTML, raw text for text/JSON, capped at 50k characters.
 */
export async function webFetch(raw: string, opts: { signal?: AbortSignal; fetchImpl?: typeof fetch; resolve?: typeof lookup } = {}): Promise<string> {
  const doFetch = opts.fetchImpl ?? fetch;
  let url = await assertPublicUrl(raw, opts.resolve);
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
  for (let hop = 0; ; hop++) {
    const res = await doFetch(url, {
      redirect: 'manual',
      signal,
      headers: { 'user-agent': 'Brian/0.1 (+web_fetch tool)', accept: 'text/html,text/plain,application/json;q=0.9,*/*;q=0.5' },
    });
    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
      if (hop >= MAX_REDIRECTS) throw new Error('Too many redirects');
      url = await assertPublicUrl(new URL(res.headers.get('location')!, url).toString(), opts.resolve);
      continue;
    }
    if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText} for ${url}`);
    const type = res.headers.get('content-type') ?? '';
    const body = await readCapped(res);
    let out: string;
    if (/html/i.test(type) || /^\s*<(!doctype|html)/i.test(body)) {
      const r = extractReadable(body, url.toString());
      out = `# ${r.title || url}\n${url}\n\n${r.text}`;
    } else if (/^(text\/|application\/(json|xml|.*\+json|.*\+xml))/i.test(type) || !type) {
      out = `${url}\n\n${body}`;
    } else {
      throw new Error(`Unsupported content type ${type} (web_fetch reads text and HTML pages)`);
    }
    return out.length > WEB_FETCH_MAX_CHARS
      ? `${out.slice(0, WEB_FETCH_MAX_CHARS)}\n… (cut at ${WEB_FETCH_MAX_CHARS.toLocaleString('en-US')} characters)`
      : out;
  }
}

async function readCapped(res: Response): Promise<string> {
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    n += value.length;
    if (n > MAX_BYTES) {
      await reader.cancel();
      break;
    }
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}
