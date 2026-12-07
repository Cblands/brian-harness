import { lookup } from 'node:dns/promises';
import http, { type IncomingMessage } from 'node:http';
import https from 'node:https';
import { isIP, type LookupFunction } from 'node:net';
import { networkInterfaces } from 'node:os';
import { pipeline } from 'node:stream';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';
import { Readability } from '@mozilla/readability';

export const WEB_FETCH_MAX_CHARS = 50_000;
const MAX_REDIRECTS = 5;
const TIMEOUT_MS = 20_000;
const MAX_BYTES = 5 * 1024 * 1024;
const HEADERS = {
  'user-agent': 'Brian/0.1 (+web_fetch tool)',
  accept: 'text/html,text/plain,application/json;q=0.9,*/*;q=0.5',
  'accept-encoding': 'gzip, deflate, br',
};

type Resolve = (host: string) => Promise<{ address: string; family: number }[]>;

function isPrivateV4(ip: string): boolean {
  const [a, b] = ip.split('.').map(Number) as [number, number];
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

/** The eight 16-bit groups of an IPv6 address, whichever way it is written (zero runs, a dotted IPv4 tail, upper case). */
function ipv6Groups(ip: string): number[] {
  const hex = ip.replace(/(\d+)\.(\d+)\.(\d+)\.(\d+)$/, (_, a, b, c, d) => `${((+a << 8) | +b).toString(16)}:${((+c << 8) | +d).toString(16)}`);
  const [left, right] = hex.split('::') as [string, string | undefined];
  const l = left ? left.split(':') : [];
  const r = right ? right.split(':') : [];
  const zeros = right === undefined ? [] : Array<string>(8 - l.length - r.length).fill('0');
  return [...l, ...zeros, ...r].map((g) => parseInt(g, 16));
}

/** The IPv4 address an IPv6 address carries (IPv4-mapped, IPv4-compatible, translated, NAT64, 6to4), or null. */
function carriedV4(g: number[]): string | null {
  const zero = (from: number, to: number) => g.slice(from, to).every((x) => x === 0);
  const v4 = (hi: number, lo: number) => `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
  // ::/96 (unspecified, loopback, IPv4-compatible), ::ffff:0:0/96 (mapped), ::ffff:0:0:0/96 (translated), 64:ff9b::/96 (NAT64)
  if (zero(0, 5) && (g[5] === 0 || g[5] === 0xffff)) return v4(g[6]!, g[7]!);
  if (zero(0, 4) && g[4] === 0xffff && g[5] === 0) return v4(g[6]!, g[7]!);
  if (g[0] === 0x64 && g[1] === 0xff9b && zero(2, 6)) return v4(g[6]!, g[7]!);
  if (g[0] === 0x2002) return v4(g[1]!, g[2]!);
  return null;
}

/**
 * Loopback, private, link-local, site-local, CGNAT, multicast and other non-public addresses (v4 and v6).
 * IPv6 forms that carry an IPv4 address (mapped, compatible, NAT64, 6to4) are judged by that IPv4 address, because
 * they can reach it: the URL parser itself turns [::ffff:127.0.0.1] into [::ffff:7f00:1]. Anything that is not an address is refused.
 */
export function isPrivateAddress(ip: string): boolean {
  const addr = ip.replace(/%.*$/, '');
  const kind = isIP(addr);
  if (kind === 4) return isPrivateV4(addr);
  if (kind !== 6) return true;
  const g = ipv6Groups(addr);
  const inner = carriedV4(g);
  if (inner) return isPrivateV4(inner);
  const top = g[0]!;
  return (
    (top === 0x64 && g[1] === 0xff9b && g[2] === 1) || // local-use NAT64, 64:ff9b:1::/48
    (top & 0xfe00) === 0xfc00 || // unique-local fc00::/7
    (top & 0xffc0) === 0xfe80 || // link-local fe80::/10
    (top & 0xffc0) === 0xfec0 || // site-local fec0::/10
    (top & 0xff00) === 0xff00 // multicast
  );
}

/** An address as a string of bits: 32 for IPv4, 128 for IPv6. */
function addressBits(addr: string): string | null {
  const kind = isIP(addr);
  if (kind === 4)
    return addr
      .split('.')
      .map((n) => Number(n).toString(2).padStart(8, '0'))
      .join('');
  if (kind === 6)
    return ipv6Groups(addr)
      .map((g) => g.toString(2).padStart(16, '0'))
      .join('');
  return null;
}

type Interfaces = Record<string, { cidr: string | null }[] | undefined>;

/**
 * An address on a network this Mac is attached to: the Mac's own addresses and its neighbours.
 *
 * The ranges in `isPrivateAddress` are private by their numbers. With IPv6 a home or office network usually hands out
 * public addresses, so the router's page, a printer or this Mac's own development server has an address that no
 * range marks as private, and only a firewall keeps the outside from it. A request from this Mac is inside that
 * firewall. So an address in the same subnet as one of this Mac's interfaces is refused as well.
 */
export function isOwnNetworkAddress(ip: string, interfaces: Interfaces = networkInterfaces()): boolean {
  const addr = ip.replace(/%.*$/, '');
  const whole = addressBits(addr);
  if (!whole) return true;
  // An IPv6 address that carries an IPv4 one reaches that IPv4 address, so both are looked for.
  const inner = isIP(addr) === 6 ? carriedV4(ipv6Groups(addr)) : null;
  const targets = inner ? [whole, addressBits(inner)!] : [whole];
  for (const list of Object.values(interfaces))
    for (const entry of list ?? []) {
      const [base, length] = (entry.cidr ?? '').split('/');
      const own = base ? addressBits(base.replace(/%.*$/, '')) : null;
      const prefix = Number(length);
      // A prefix of 0 would name every address; no interface means that.
      if (!own || !Number.isInteger(prefix) || prefix < 1) continue;
      if (targets.some((t) => t.length === own.length && t.slice(0, prefix) === own.slice(0, prefix))) return true;
    }
  return false;
}

/** What `web_fetch` refuses in the app: an address that is private by its range, or on a network this Mac is attached to. */
const notPublic = (ip: string) => isPrivateAddress(ip) || isOwnNetworkAddress(ip);

/**
 * Throws unless the URL is http(s) and its host is not a private name or address. A host name is checked
 * again, by address, in the lookup of the connection itself (checkedLookup).
 */
function assertPublicUrl(raw: string, isPrivate: (ip: string) => boolean): URL {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new Error(`Not a URL: ${raw}`);
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('Only http and https URLs can be fetched');
  if (u.username || u.password) throw new Error('URLs with credentials cannot be fetched');
  // The URL parser has already rewritten every IPv4 spelling (127.1, 2130706433, 0x7f.0.0.1) to dotted form.
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal'))
    throw new Error('Private hosts cannot be fetched');
  // A literal address is connected to as written, without a lookup, so it is checked here.
  if (isIP(host) && isPrivate(host)) throw new Error('Private network addresses cannot be fetched');
  return u;
}

/**
 * The DNS lookup of the connection itself, so the addresses checked are the ones connected to: a name cannot
 * answer with a public address for a check and a private one for the connection.
 */
function checkedLookup(resolve: Resolve, isPrivate: (ip: string) => boolean): LookupFunction {
  return (host, options, cb) => {
    resolve(host).then(
      (addrs) => {
        if (!addrs.length || addrs.some((a) => isPrivate(a.address))) return cb(new Error('Private network addresses cannot be fetched'), '');
        if (options.all) cb(null, addrs);
        else cb(null, addrs[0]!.address, addrs[0]!.family);
      },
      (e: NodeJS.ErrnoException) => cb(e, ''),
    );
  };
}

function get(url: URL, signal: AbortSignal, checked: LookupFunction): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    // agent: false, so no pooled socket from an earlier request is reused without passing through the lookup.
    const req = (url.protocol === 'https:' ? https : http).request(url, { headers: HEADERS, signal, lookup: checked, agent: false }, resolve);
    req.on('error', reject);
    req.end();
  });
}

/** Readable text of an HTML page (Readability, falling back to stripped text). */
export async function extractReadable(html: string, url: string): Promise<{ title: string; text: string }> {
  try {
    // The HTML parser is loaded by the first page fetched, not when the app starts.
    const { parseHTML } = await import('linkedom');
    const { document } = parseHTML(html);
    const article = new Readability(document as unknown as Document, { charThreshold: 200 }).parse();
    if (article?.textContent?.trim()) return { title: article.title ?? '', text: tidy(article.textContent) };
    return { title: document.title ?? '', text: tidy(document.body?.textContent ?? '') };
  } catch {
    return { title: url, text: tidy(strippedText(html)) };
  }
}

/**
 * A page's text without a parser: scripts and styles dropped with their content, then every tag. The
 * result is text for a model and is never shown as HTML. An end tag may hold spaces or attributes
 * (`</script >`), which browsers accept.
 */
export function strippedText(html: string): string {
  return html.replace(/<script\b[\s\S]*?<\/script\b[^>]*>|<style\b[\s\S]*?<\/style\b[^>]*>/gi, ' ').replace(/<[^>]+>/g, ' ');
}

function tidy(s: string): string {
  return s
    .replace(/[ \t\f\v\r]+/g, ' ')
    .replace(/\n\s*\n\s*/g, '\n\n')
    .trim();
}

/**
 * The web_fetch tool: http(s) only, no private addresses (checked on every redirect hop, in the connection's own lookup),
 * readability-extracted text for HTML, raw text for text/JSON, capped at 50k characters.
 * Tests pass `resolve` and `isPrivate` to reach a local server; the app passes neither.
 */
export async function webFetch(raw: string, opts: { signal?: AbortSignal; resolve?: Resolve; isPrivate?: (ip: string) => boolean } = {}): Promise<string> {
  const isPrivate = opts.isPrivate ?? notPublic;
  const lookupFn = checkedLookup(opts.resolve ?? ((host) => lookup(host, { all: true })), isPrivate);
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
  let url = assertPublicUrl(raw, isPrivate);
  try {
    for (let hop = 0; ; hop++) {
      const res = await get(url, signal, lookupFn);
      const status = res.statusCode ?? 0;
      if (status >= 300 && status < 400 && res.headers.location) {
        res.destroy();
        if (hop >= MAX_REDIRECTS) throw new Error('Too many redirects');
        url = assertPublicUrl(new URL(res.headers.location, url).toString(), isPrivate);
        continue;
      }
      if (status < 200 || status >= 300) {
        res.destroy();
        throw new Error(`HTTP ${status} ${res.statusMessage ?? ''} for ${url}`);
      }
      const type = res.headers['content-type'] ?? '';
      const body = await readCapped(res);
      let out: string;
      if (/html/i.test(type) || /^\s*<(!doctype|html)/i.test(body)) {
        const r = await extractReadable(body, url.toString());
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
  } catch (e) {
    // A cancelled or timed-out request shows up as a reset socket; say why it stopped instead.
    signal.throwIfAborted();
    throw e;
  }
}

/** The body, decompressed, up to MAX_BYTES. */
async function readCapped(res: IncomingMessage): Promise<string> {
  const encoding = String(res.headers['content-encoding'] ?? '').toLowerCase();
  const decoder =
    encoding === 'gzip' || encoding === 'x-gzip'
      ? createGunzip()
      : encoding === 'deflate'
        ? createInflate()
        : encoding === 'br'
          ? createBrotliDecompress()
          : null;
  const stream = decoder ? pipeline(res, decoder, () => {}) : res;
  const chunks: Buffer[] = [];
  let n = 0;
  try {
    for await (const chunk of stream as AsyncIterable<Buffer>) {
      chunks.push(chunk);
      n += chunk.length;
      if (n > MAX_BYTES) break;
    }
  } finally {
    res.destroy();
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}
