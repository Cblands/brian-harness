import { randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';

/**
 * One-shot loopback redirect for OAuth in a desktop app (RFC 8252 §7.3): listens on
 * 127.0.0.1 (a fixed port when given, so a registered redirect URI keeps matching; else a
 * random one), serves /callback, and resolves with the authorization code from the first request
 * that carries this sign-in's state. Used by the MCP client.
 */
export interface Loopback {
  redirectUri: string;
  port: number;
  /** The state parameter to put in the authorization request (checked on the callback). */
  state: string;
  waitForCode(timeoutMs?: number): Promise<string>;
  close(): void;
}

export async function startLoopback(port = 0, path = '/callback'): Promise<Loopback> {
  const state = randomBytes(16).toString('hex');
  let settle: { resolve(code: string): void; reject(e: Error): void } | null = null;
  let early: { code?: string; error?: Error } | null = null;
  const finish = (r: { code?: string; error?: Error }) => {
    if (settle) {
      if (r.code) settle.resolve(r.code);
      else settle.reject(r.error!);
      settle = null;
    } else early ??= r;
  };
  const server: Server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (url.pathname !== path) {
      res.writeHead(404).end();
      return;
    }
    const error = url.searchParams.get('error');
    const code = url.searchParams.get('code');
    // Only the browser that was sent to the sign-in page knows the state. A request without it is not
    // part of this sign-in (another page on this Mac can reach the port), so it is answered and
    // otherwise ignored: it can neither supply a code nor end the wait.
    const ours = url.searchParams.get('state') === state;
    const ok = ours && !error && !!code;
    res.writeHead(ok ? 200 : 400, { 'content-type': 'text/html; charset=utf-8' });
    res.end(
      `<!doctype html><meta charset="utf-8"><title>Brian</title><body style="font:15px -apple-system,sans-serif;padding:40px">${
        ok
          ? 'Signed in. You can close this window and return to Brian.'
          : `Sign-in failed: ${escapeHtml(ours ? (error ?? 'the response had no code') : 'the response did not match this sign-in')}. Return to Brian and try again.`
      }</body>`,
    );
    if (!ours) return;
    if (ok) finish({ code: code! });
    else
      finish({
        error: new Error(
          error
            ? `Authorization failed: ${error}${url.searchParams.get('error_description') ? ` (${url.searchParams.get('error_description')})` : ''}`
            : 'Authorization response had no code',
        ),
      });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve());
  });
  const actual = (server.address() as { port: number }).port;
  return {
    redirectUri: `http://127.0.0.1:${actual}${path}`,
    port: actual,
    state,
    waitForCode: (timeoutMs = 5 * 60_000) =>
      new Promise<string>((resolve, reject) => {
        if (early) return early.code ? resolve(early.code) : reject(early.error!);
        const timer = setTimeout(() => {
          settle = null;
          reject(new Error('Sign-in timed out (no response from the browser within 5 minutes)'));
        }, timeoutMs);
        settle = {
          resolve: (c) => (clearTimeout(timer), resolve(c)),
          reject: (e) => (clearTimeout(timer), reject(e)),
        };
      }),
    close: () => server.close(),
  };
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}
