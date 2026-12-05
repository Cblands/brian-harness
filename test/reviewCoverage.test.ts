import { describe, expect, it } from 'vitest';
import { coverageOf, globMatches, readSet, shellWords } from '../src/main/github/coverage';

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

  it('matches globs the way a pathspec reads them', () => {
    const yes: [string, string][] = [
      ['*.ts', 'a.ts'],
      ['src/*.ts', 'src/a.ts'],
      ['src/**/*.ts', 'src/a.ts'],
      ['src/**/*.ts', 'src/lib/deep/b.ts'],
      ['**/*.svelte', 'src/lib/c.svelte'],
      ['**', 'src/lib/c.svelte'],
      ['src/**', 'src/lib/c.svelte'],
      ['src/lib/?.ts', 'src/lib/b.ts'],
      ['src/*/b.ts', 'src/lib/b.ts'],
      ['src/a.t*', 'src/a.ts'],
      ['src/[id]/page.ts', 'src/[id]/page.ts'],
      ['src/(app)/+page.ts*', 'src/(app)/+page.ts'],
    ];
    const no: [string, string][] = [
      ['*.ts', 'src/a.ts'],
      ['src/*.ts', 'src/lib/b.ts'],
      ['src/?.ts', 'src/ab.ts'],
      ['src/?b.ts', 'src//b.ts'],
      ['src/**/*.ts', 'src/a.tsx'],
      ['src/a.ts*', 'src/a.t'],
      ['src/a+.ts', 'src/aa.ts'],
      ['src/a.ts', 'src/a-ts'],
      ['', 'a'],
    ];
    for (const [glob, file] of yes) expect(globMatches(glob, file), `${glob} ~ ${file}`).toBe(true);
    for (const [glob, file] of no) expect(globMatches(glob, file), `${glob} !~ ${file}`).toBe(false);
  });

  it('a pattern written to make matching slow costs no more than a plain one', () => {
    // As a regular expression this pattern took 36 s at six repeats and did not finish at seven.
    const file = `src/${'a'.repeat(120)}.ts`;
    const slow = `${'**a'.repeat(60)}!`;
    const started = performance.now();
    expect(globMatches(slow, file)).toBe(false);
    expect(
      coverageOf(
        [file, ...files],
        readSet(
          [
            { name: 'Read', input: { file_path: slow } },
            { name: 'repo_diff', input: { path: [slow, 'src/a.ts'] } },
          ],
          '/repo',
        ),
      ).read,
    ).toEqual(['src/a.ts']);
    expect(performance.now() - started).toBeLessThan(500);
    // A path argument too long to be a path is not matched at all.
    expect(coverageOf(['a.ts'], readSet([{ name: 'Read', input: { file_path: `${'*'.repeat(401)}` } }], '/repo')).read).toEqual([]);
    expect(coverageOf(['a.ts'], readSet([{ name: 'Read', input: { file_path: '*'.repeat(400) } }], '/repo')).read).toEqual(['a.ts']);
  });

  it('a whole-range git diff without paths covers every file', () => {
    expect(coverageOf(files, readSet([bash('git diff abc123 HEAD')], '/repo')).unread).toEqual([]);
    expect(coverageOf(files, readSet([bash('git diff --name-only abc123 HEAD')], '/repo')).unread).toHaveLength(4);
  });
});
