import { chmodSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const MAIN = join(__dirname, '..', 'src', 'main');

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? sources(path) : /\.ts$/.test(name) ? [path] : [];
  });
}

describe('startup', () => {
  const shell = process.env.SHELL;
  afterEach(() => {
    process.env.SHELL = shell;
  });

  it('asks the login shell for its PATH once, however many ask before it has answered', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'brian-shell-'));
    const runs = join(dir, 'runs');
    const fake = join(dir, 'shell');
    writeFileSync(runs, '');
    writeFileSync(fake, `#!/bin/sh\necho run >> "${runs}"\nsleep 0.2\nprintf '__PATH__/from/the/shell__PATH__'\n`);
    chmodSync(fake, 0o755);
    process.env.SHELL = fake;
    vi.resetModules();
    const { resolveShellPath } = await import('../src/main/platform/shellEnv');

    const paths = await Promise.all([resolveShellPath(), resolveShellPath(), resolveShellPath()]);
    expect(paths.map((p) => p.split(':')[0])).toEqual(['/from/the/shell', '/from/the/shell', '/from/the/shell']);
    await resolveShellPath();
    expect(readFileSync(runs, 'utf8').trim().split('\n')).toEqual(['run']);
  });

  it('loads the large SDKs on first use, not when the app starts', () => {
    // A static import of one of these is evaluated before the window is made (docs/architecture.md, "Startup").
    // Types are free: `import type` leaves nothing in the bundle.
    const lazy = /^import\s+(?!type\b)[^;]*?\sfrom\s+'(openai|@anthropic-ai\/sdk|linkedom|@aws-sdk\/[^']+|@modelcontextprotocol\/[^']+)';/gm;
    const eager = sources(MAIN).flatMap((path) => [...readFileSync(path, 'utf8').matchAll(lazy)].map((m) => `${relative(MAIN, path)}: ${m[1]}`));
    expect(eager).toEqual([]);
  });
});
