import { readFile } from 'node:fs/promises';
import { protocol } from 'electron';
import { APP_SCHEME, appFile } from '../lib/appPage';

/** Declares the page's scheme. Electron accepts this only before the app is ready. */
export function registerAppScheme(): void {
  protocol.registerSchemesAsPrivileged([{ scheme: APP_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } }]);
}

/** Serves the built page from its folder, and nothing else: a path outside it, or another kind of file, is not found. */
export function serveAppPage(rendererDir: string): void {
  protocol.handle(APP_SCHEME, async (request) => {
    const file = request.method === 'GET' ? appFile(request.url, rendererDir) : null;
    const body = file ? await readFile(file.path).catch(() => null) : null;
    if (!file || !body) return new Response('Not found', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } });
    return new Response(new Uint8Array(body), { headers: { 'content-type': file.type, 'x-content-type-options': 'nosniff', 'cache-control': 'no-cache' } });
  });
}
