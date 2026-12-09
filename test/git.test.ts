import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { git } from '../src/main/platform/git';
import { cliBaseEnv } from '../src/main/platform/shellEnv';

const tmp = mkdtempSync(join(tmpdir(), 'brian-git-'));
afterAll(() => execFileSync('rm', ['-rf', tmp]));

const PATH = process.env.PATH ?? '';
const sh = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', '-c', 'init.defaultBranch=main', ...args], { cwd, encoding: 'utf8' });

/**
 * A clone set up the way Husky sets one up: `core.hooksPath` is relative, so git looks for hooks
 * inside whichever worktree it is run in. The `pr` branch carries hooks that leave a marker.
 */
function cloneWithHooksOnBranch(name: string): { repo: string; marker: string } {
  const repo = join(tmp, name);
  const marker = join(tmp, `${name}-hook-ran`);
  mkdirSync(repo);
  sh(repo, 'init', '-q');
  writeFileSync(join(repo, 'a.txt'), 'one\n');
  sh(repo, 'add', '.');
  sh(repo, 'commit', '-qm', 'base');
  sh(repo, 'config', 'core.hooksPath', '.husky');
  sh(repo, 'checkout', '-qb', 'pr');
  mkdirSync(join(repo, '.husky'));
  for (const hook of ['post-checkout', 'pre-commit', 'post-commit']) {
    writeFileSync(join(repo, '.husky', hook), `#!/bin/sh\necho ${hook} >> '${marker}'\n`);
    chmodSync(join(repo, '.husky', hook), 0o755);
  }
  sh(repo, 'add', '.');
  sh(repo, '-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'hooks');
  sh(repo, '-c', 'core.hooksPath=/dev/null', 'checkout', '-q', 'main');
  return { repo, marker };
}

describe('git hooks', () => {
  it('a branch that carries hooks cannot run them: not on checkout, not on commit', async () => {
    const { repo, marker } = cloneWithHooksOnBranch('helper');
    const worktree = join(tmp, 'helper-wt');
    await git(repo, ['worktree', 'add', '--detach', worktree, 'pr'], { path: PATH });
    expect(existsSync(join(worktree, '.husky', 'post-checkout'))).toBe(true);
    await git(worktree, ['checkout', '--detach', 'HEAD'], { path: PATH });
    writeFileSync(join(worktree, 'a.txt'), 'two\n');
    await git(worktree, ['-c', 'user.name=T', '-c', 'user.email=t@example.com', 'commit', '-qam', 'change'], { path: PATH });
    expect(existsSync(marker)).toBe(false);
  });

  it('the same holds for git started by any CLI Brian launches (gh, an agent, a test command)', () => {
    const { repo, marker } = cloneWithHooksOnBranch('cli');
    const worktree = join(tmp, 'cli-wt');
    // As a subprocess would run it: plain git, with nothing but the environment Brian hands over.
    const env = cliBaseEnv(PATH);
    execFileSync('git', ['worktree', 'add', '--detach', worktree, 'pr'], { cwd: repo, env });
    expect(existsSync(join(worktree, '.husky', 'post-checkout'))).toBe(true);
    execFileSync('git', ['checkout', '--detach', 'HEAD'], { cwd: worktree, env });
    expect(existsSync(marker)).toBe(false);
  });

  it('keeps git settings that were already passed through the environment', () => {
    const before = { ...process.env };
    try {
      Object.assign(process.env, { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'user.name', GIT_CONFIG_VALUE_0: 'Kept' });
      const env = cliBaseEnv(PATH);
      const setting = (key: string) => execFileSync('git', ['config', '--get', key], { cwd: tmp, env, encoding: 'utf8' }).trim();
      // Brian's settings follow the one that was there; they do not take its place.
      expect(setting('user.name')).toBe('Kept');
      expect(setting('core.hooksPath')).toBe('/dev/null');
    } finally {
      for (const k of ['GIT_CONFIG_COUNT', 'GIT_CONFIG_KEY_0', 'GIT_CONFIG_VALUE_0']) {
        if (before[k] === undefined) delete process.env[k];
        else process.env[k] = before[k];
      }
    }
  });
});
