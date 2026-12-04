import { describe, expect, it } from 'vitest';
import { coverageOf, readSet, shellWords } from '../src/main/github/coverage';

const bash = (command: string) => ({ name: 'Bash', input: { command } });
const files = ['src/a.ts', 'src/lib/b.ts', 'src/lib/c.svelte', 'test/a.test.ts'];

describe('review coverage', () => {
  it('splits shell words with quotes', () => {
    expect(shellWords(`git diff abc HEAD -- 'src/a b.ts' "x y" z`)).toEqual(['git', 'diff', 'abc', 'HEAD', '--', 'src/a b.ts', 'x y', 'z']);
  });

  it('counts Read, cat/head/tail and git diff pathspecs (files, folders, globs); not grep or --stat', () => {
    const uses = [
      { name: 'Read', input: { file_path: '/repo/src/a.ts' } },
      bash('git diff m HEAD -- src/lib/ | head -50'),
      bash('grep -rn foo test/ ; git diff --stat m HEAD'),
      { name: 'Grep', input: { pattern: 'x', path: 'test' } },
    ];
    expect(coverageOf(files, readSet(uses, '/repo'))).toEqual({ read: ['src/a.ts', 'src/lib/b.ts', 'src/lib/c.svelte'], unread: ['test/a.test.ts'] });
    expect(coverageOf(files, readSet([bash('sed -n 1,5p x; tail -n 20 test/a.test.ts')], '/repo')).read).toEqual(['test/a.test.ts']);
    expect(coverageOf(files, readSet([bash('git diff m HEAD -- "src/**/*.svelte"')], '/repo')).read).toEqual(['src/lib/c.svelte']);
  });

  it('counts repo_diff with a path or a list of paths; the list of changed files (no path) reads nothing', () => {
    const diff = (input: unknown) => ({ name: 'repo_diff', input });
    expect(coverageOf(files, readSet([diff({ path: 'src/a.ts' }), diff({ path: ['src/lib/b.ts', './test/a.test.ts'] })], '/repo')).unread).toEqual([
      'src/lib/c.svelte',
    ]);
    expect(coverageOf(files, readSet([diff({})], '/repo')).read).toEqual([]);
  });

  it('a whole-range git diff without paths covers every file', () => {
    expect(coverageOf(files, readSet([bash('git diff abc123 HEAD')], '/repo')).unread).toEqual([]);
    expect(coverageOf(files, readSet([bash('git diff --name-only abc123 HEAD')], '/repo')).unread).toHaveLength(4);
  });
});
