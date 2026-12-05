import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { menuTemplate, permissionAllowed } from '../src/main/app/browserPolicy';
import { appFile, APP_PAGE } from '../src/main/lib/appPage';

const dir = '/Applications/Brian.app/Contents/Resources/app.asar/out/renderer';
const root = join(__dirname, '..');

describe('the app page', () => {
  it('is served from the built renderer folder only', () => {
    expect(APP_PAGE).toBe('app://brian/index.html');
    expect(appFile('app://brian/index.html', dir)).toEqual({ path: `${dir}/index.html`, type: 'text/html; charset=utf-8' });
    expect(appFile('app://brian/', dir)?.path).toBe(`${dir}/index.html`);
    expect(appFile('app://brian/index.html?x=1#popover', dir)?.path).toBe(`${dir}/index.html`);
    expect(appFile('app://brian/assets/index-Dx3.js', dir)).toEqual({ path: `${dir}/assets/index-Dx3.js`, type: 'text/javascript; charset=utf-8' });
    expect(appFile('app://brian/assets/index-Dx3.css', dir)?.type).toBe('text/css; charset=utf-8');
    // Dots the address parser folds away name a file in the folder (one that is not there); nothing reaches a parent.
    for (const url of [
      'app://brian/../main/index.js',
      'app://brian/assets/../../main/index.js',
      'app://brian/%2e%2e/main/index.js',
      'app://brian//etc/passwd.html',
    ])
      expect(appFile(url, dir)?.path.startsWith(`${dir}/`), url).toBe(true);
    for (const url of [
      // Dots and separators that only appear once the path is decoded.
      'app://brian/assets/%2e%2e%2f%2e%2e%2fmain/index.js',
      'app://brian/..%5cmain%5cindex.js',
      'app://brian/%00.html',
      'app://brian/%E0%A4%A.html',
      // Another host, or not this scheme.
      'app://other/index.html',
      'app://user@brian/index.html',
      'app://brian:8080/index.html',
      'file:///Users/name/.ssh/id_ed25519',
      'https://brian/index.html',
      // In the folder, but not a kind of file the page uses.
      'app://brian/assets/index.js.map',
      'app://brian/notes.txt',
      'app://brian/assets',
      'not a url',
    ])
      expect(appFile(url, dir), url).toBeNull();
    expect(appFile('app://brian/assets/index.js', '/')).toBeNull();
  });

  it('gets the clipboard and no other web permission; another page gets none', () => {
    const built = { rendererUrl: undefined };
    expect(permissionAllowed('clipboard-sanitized-write', 'app://brian/index.html', built)).toBe(true);
    for (const permission of ['media', 'geolocation', 'notifications', 'clipboard-read', 'openExternal', 'fullscreen', 'hid', 'usb', 'serial', 'fileSystem'])
      expect(permissionAllowed(permission, 'app://brian/index.html', built), permission).toBe(false);
    for (const url of ['https://example.com/', 'file:///Users/name/index.html', 'app://other/index.html', '', undefined])
      expect(permissionAllowed('clipboard-sanitized-write', url, built), String(url)).toBe(false);
    expect(permissionAllowed('clipboard-sanitized-write', 'http://localhost:5173/', { rendererUrl: 'http://localhost:5173' })).toBe(true);
  });

  it('has a policy that allows no plugins, no <base> and no form posts', () => {
    const html = readFileSync(join(root, 'src/renderer/index.html'), 'utf8');
    const csp = /http-equiv="Content-Security-Policy"\s+content="([^"]+)"/.exec(html)?.[1] ?? '';
    const directives = Object.fromEntries(csp.split(';').map((d) => [d.trim().split(/\s+/)[0], d.trim().split(/\s+/).slice(1).join(' ')]));
    expect(directives).toMatchObject({
      'default-src': "'self'",
      'script-src': "'self'",
      'object-src': "'none'",
      'base-uri': "'none'",
      'form-action': "'none'",
    });
    expect(csp).not.toMatch(/unsafe-eval|\*|https?:/);
  });

  it('has no Reload or Developer Tools item in a release menu', () => {
    const roles = (release: boolean) => JSON.stringify(menuTemplate(release));
    expect(roles(true)).not.toMatch(/viewMenu|toggleDevTools|reload/i);
    // Close Window, and copy and paste, come from the menu bar on macOS.
    expect(roles(true)).toMatch(/fileMenu.*editMenu/);
    expect(roles(false)).toMatch(/viewMenu/);
  });
});
