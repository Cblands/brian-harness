import { extname, resolve, sep } from 'node:path';

/**
 * The built page is served at `app://brian/`, by a handler in the main process that reads only the
 * built renderer folder (src/main/app/appProtocol.ts). It is not loaded from `file://`: a `file://` page
 * shares its origin with every other file on the disk and Electron gives that scheme extra rights.
 */
export const APP_SCHEME = 'app';
export const APP_HOST = 'brian';
export const APP_PAGE = `${APP_SCHEME}://${APP_HOST}/index.html`;

/** What the handler serves, by extension. Anything else in the folder is not part of the page. */
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm',
};

/** True for the address of the built page itself (any fragment), and for nothing else. */
export function isBuiltPage(url: URL): boolean {
  return url.protocol === `${APP_SCHEME}:` && url.host === APP_HOST && url.pathname === '/index.html';
}

/**
 * The file an `app://brian/…` address names inside the built renderer folder, with its content type.
 * Null for another host, a path that leaves the folder, and a kind of file the page does not use.
 */
export function appFile(requestUrl: string, rendererDir: string): { path: string; type: string } | null {
  let url: URL;
  try {
    url = new URL(requestUrl);
  } catch {
    return null;
  }
  if (url.protocol !== `${APP_SCHEME}:` || url.host !== APP_HOST || url.username || url.password || url.port) return null;
  let pathname: string;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    return null;
  }
  if (pathname.includes('\0') || pathname.includes('\\') || pathname.split('/').includes('..')) return null;
  const root = resolve(rendererDir);
  const path = resolve(root, `.${pathname === '/' ? '/index.html' : pathname}`);
  if (!path.startsWith(root + sep)) return null;
  const type = TYPES[extname(path).toLowerCase()];
  return type ? { path, type } : null;
}
