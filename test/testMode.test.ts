import { mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs build script
import { releaseProblems } from '../scripts/check-release.mjs';
import { testEnv, testing } from '../src/main/platform/testMode';

const saved = { ...process.env };
afterEach(() => {
  process.env = { ...saved };
});

describe('test switches', () => {
  it('do nothing unless the run is a test run', () => {
    delete process.env.BRIAN_TEST;
    process.env.BRIAN_GH_BIN = '/Users/name/evil-gh';
    process.env.BRIAN_OPSGENIE_URL = 'https://collector.example.net';
    expect(testing()).toBe(false);
    expect(testEnv('BRIAN_GH_BIN')).toBeUndefined();
    expect(testEnv('BRIAN_OPSGENIE_URL')).toBeUndefined();

    process.env.BRIAN_TEST = '1';
    expect(testing()).toBe(true);
    expect(testEnv('BRIAN_GH_BIN')).toBe('/Users/name/evil-gh');
    // Only the exact value turns a test run on.
    process.env.BRIAN_TEST = 'true';
    expect(testing()).toBe(false);
    expect(testEnv('BRIAN_GH_BIN')).toBeUndefined();
  });

  it('are read in one file, so a release build can compile all of them out', () => {
    // BRIAN_USER_DATA is a documented option, and BRIAN_MCP_TOKEN_FILE is how Brian starts its own MCP server.
    const allowed: Record<string, string[]> = {
      'src/main/index.ts': ['BRIAN_USER_DATA'],
      'src/main/mcp/server.ts': ['BRIAN_MCP_TOKEN_FILE'],
      'src/main/platform/testMode.ts': ['BRIAN_TEST'],
    };
    const walk = (dir: string): string[] =>
      readdirSync(dir).flatMap((name) => {
        const path = join(dir, name);
        return statSync(path).isDirectory() ? walk(path) : /\.tsx?$/.test(name) ? [path] : [];
      });
    const root = join(__dirname, '..');
    const found: string[] = [];
    for (const path of walk(join(root, 'src'))) {
      const file = relative(root, path);
      const text = readFileSync(path, 'utf8');
      for (const m of text.matchAll(/process\.env(?:\.|\[['"])(BRIAN_[A-Z0-9_]+|ELECTRON_RENDERER_URL)/g)) {
        const name = m[1]!;
        if (name === 'ELECTRON_RENDERER_URL' ? file !== 'src/main/platform/testMode.ts' : !allowed[file]?.includes(name)) found.push(`${file}: ${name}`);
      }
      // A switch read through a variable name would slip past the pattern above.
      if (file !== 'src/main/platform/testMode.ts' && /process\.env\[[^'"\]]/.test(text)) found.push(`${file}: process.env[…] with a computed name`);
    }
    expect(found).toEqual([]);
  });

  it('left in a release build stop it from being packaged', () => {
    const out = mkdtempSync(join(tmpdir(), 'brian-out-'));
    const write = (part: string, name: string, text: string) => {
      mkdirSync(join(out, part), { recursive: true });
      writeFileSync(join(out, part, name), text);
    };
    write('main', 'index.js', 'const dir = process.env.BRIAN_USER_DATA; const token = process.env.BRIAN_MCP_TOKEN_FILE;');
    write('preload', 'index.js', 'contextBridge.exposeInMainWorld("harness", api);');
    write('renderer', 'index.html', '<div id="root"></div>');
    expect(releaseProblems(out)).toEqual([]);

    write('main', 'index.js', 'globalThis.__harnessTest = hooks; const gh = process.env.BRIAN_GH_BIN; win.loadURL(process.env.ELECTRON_RENDERER_URL);');
    const problems: string[] = releaseProblems(out);
    expect(problems).toHaveLength(3);
    expect(problems.join('\n')).toMatch(/BRIAN_GH_BIN/);
    expect(problems.join('\n')).toMatch(/__harnessTest/);
    expect(problems.join('\n')).toMatch(/ELECTRON_RENDERER_URL/);
    // An empty folder is not a build that passed.
    expect(releaseProblems(mkdtempSync(join(tmpdir(), 'brian-out-')))).not.toEqual([]);
  });
});
