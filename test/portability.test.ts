import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * "Nothing user-specific in the app" as a checked property: shipped files must not contain
 * the current machine's identity. The denylist is derived at test time (git identity, OS
 * user, home dir), so the check itself carries no personal data.
 */
const ROOT = join(__dirname, '..');
const SCAN = [
  'src',
  'scripts',
  'test',
  'e2e',
  'docs',
  '.github',
  'README.md',
  'CHANGELOG.md',
  'AGENTS.md',
  'CLAUDE.md',
  'package.json',
  'electron.vite.config.ts',
  'vitest.config.ts',
  'electron-builder.yml',
];

function files(p: string): string[] {
  const abs = join(ROOT, p);
  let st;
  try {
    st = statSync(abs);
  } catch {
    return [];
  }
  if (st.isFile()) return [abs];
  return readdirSync(abs).flatMap((f) => files(join(p, f)));
}

function git(key: string): string | null {
  try {
    return execFileSync('git', ['config', key], { cwd: ROOT }).toString().trim() || null;
  } catch {
    return null;
  }
}

/**
 * Account names that build machines use and that are ordinary words. Such a name identifies nobody
 * and appears in the code as a word (GitHub's runners log in as `runner`), so it is not looked
 * for. The home folder of the account still is.
 */
const SERVICE_ACCOUNTS = new Set(['runner', 'root', 'admin', 'user', 'build', 'node', 'ubuntu', 'vscode']);

describe('portability', () => {
  const osUser = SERVICE_ACCOUNTS.has(userInfo().username.toLowerCase()) ? null : userInfo().username;
  const identity = [git('user.email'), git('user.name'), osUser, homedir()].filter((s): s is string => !!s && s.length >= 4);
  const patterns: [string, RegExp][] = [
    ['absolute home path', /\/Users\/(?!\$|<|x\b|name\b)[A-Za-z0-9._-]+\//],
    ['absolute home path', /\/home\/(?!\$|<)[a-z0-9._-]+\//],
    ...identity.map((s): [string, RegExp] => ['machine identity', new RegExp(s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i')]),
  ];

  it('scans a meaningful set of files', () => {
    expect(SCAN.flatMap(files).length).toBeGreaterThan(20);
  });

  it('has no personal paths or identity in shipped files', () => {
    const hits: string[] = [];
    for (const f of SCAN.flatMap(files)) {
      if (f.endsWith('portability.test.ts')) continue;
      const text = readFileSync(f, 'utf8');
      for (const [what, re] of patterns) {
        const m = re.exec(text);
        if (m) hits.push(`${relative(ROOT, f)}: ${what} (${m[0].slice(0, 12)}…)`);
      }
    }
    expect(hits).toEqual([]);
  });
});
