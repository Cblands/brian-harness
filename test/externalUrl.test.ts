import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { externalUrl } from '../src/main/lib/externalUrl';

describe('addresses Brian opens in the browser', () => {
  it('opens https anywhere and plain http on this Mac', () => {
    expect(externalUrl('https://github.com/acme/web/pull/2')).toBe('https://github.com/acme/web/pull/2');
    expect(externalUrl('http://127.0.0.1:49152/callback?code=1')).toBe('http://127.0.0.1:49152/callback?code=1');
    expect(externalUrl('http://localhost:5173/')).toBe('http://localhost:5173/');
    expect(externalUrl('http://[::1]:8080/')).toBe('http://[::1]:8080/');
  });

  it('refuses every other scheme, http to another machine, and an address with a user name in it', () => {
    for (const url of [
      'file:///Applications/Calculator.app',
      'smb://files.example/share',
      'vscode://file/etc/hosts',
      'javascript:alert(1)',
      'data:text/html,<script>1</script>',
      'ftp://example.com/x',
      'http://example.com/',
      'http://127.0.0.1.example.com/',
      'http://localhost.example.com/',
      'https://github.com@attacker.example/login',
      'https://user:pass@example.com/',
      'not an address',
      '',
    ])
      expect(externalUrl(url), url).toBeNull();
  });

  it('is the only way the main process opens one', () => {
    const src = resolve(__dirname, '../src/main');
    const files = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
        e.isDirectory() ? files(join(dir, e.name)) : e.name.endsWith('.ts') ? [join(dir, e.name)] : [],
      );
    const callers = files(src)
      .filter((f) => readFileSync(f, 'utf8').includes('shell.openExternal('))
      .map((f) => relative(src, f));
    expect(callers).toEqual(['app/openExternal.ts']);
  });
});
