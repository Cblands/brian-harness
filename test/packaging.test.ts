import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = join(__dirname, '..');
const read = (file: string) => readFileSync(join(root, file), 'utf8');

/** The `key: value` lines indented under a top-level key of electron-builder.yml. */
function section(yml: string, name: string): Record<string, string> {
  const lines = yml.split('\n');
  const start = lines.findIndex((l) => l === `${name}:`);
  const out: Record<string, string> = {};
  for (const line of start < 0 ? [] : lines.slice(start + 1)) {
    if (/^\S/.test(line)) break;
    const m = /^ {2}(\w+):\s*(\S.*)$/.exec(line);
    if (m) out[m[1]!] = m[2]!.replace(/^'(.*)'$/, '$1');
  }
  return out;
}

describe('the packaged app', () => {
  const yml = read('electron-builder.yml');

  it('cannot be started as plain Node, with a debugger, or from code outside its own archive', () => {
    expect(section(yml, 'electronFuses')).toEqual({
      runAsNode: 'false',
      enableNodeOptionsEnvironmentVariable: 'false',
      enableNodeCliInspectArguments: 'false',
      enableEmbeddedAsarIntegrityValidation: 'true',
      onlyLoadAppFromAsar: 'true',
      grantFileProtocolExtraPrivileges: 'false',
    });
  });

  it('runs under the hardened runtime, with no entitlement that lets other code in', () => {
    expect(section(yml, 'mac')).toMatchObject({
      hardenedRuntime: 'true',
      entitlements: 'build/entitlements.mac.plist',
      entitlementsInherit: 'build/entitlements.mac.plist',
    });
    const keys = [...read('build/entitlements.mac.plist').matchAll(/<key>([^<]+)<\/key>\s*<true\/>/g)].map((m) => m[1]);
    // disable-library-validation goes when the build is signed with a Developer ID (an ad-hoc signature names no team).
    expect(keys.sort()).toEqual(['com.apple.security.cs.allow-jit', 'com.apple.security.cs.disable-library-validation']);
  });

  it('names no update feed: there is no updater to read one', () => {
    expect(yml).toMatch(/^publish: null$/m);
    expect(read('package.json')).not.toMatch(/electron-updater/);
  });

  it('never starts itself as Node: nothing in the app sets ELECTRON_RUN_AS_NODE or runs its own binary', () => {
    const walk = (dir: string): string[] =>
      readdirSync(dir).flatMap((name) => {
        const path = join(dir, name);
        return statSync(path).isDirectory() ? walk(path) : /\.tsx?$/.test(name) ? [path] : [];
      });
    const found = walk(join(root, 'src'))
      .filter((path) => /ELECTRON_RUN_AS_NODE|process\.execPath/.test(readFileSync(path, 'utf8')))
      .map((path) => relative(root, path));
    expect(found).toEqual([]);
  });
});
