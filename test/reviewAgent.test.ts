import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { Account } from '@shared/types';
import { claudeArgs } from '../src/main/backends/claude-cli';
import type { GhPrDetails } from '../src/main/github/client';
import { buildReviewPrompt, fileTier, parseReviewDraft, diffLineMap } from '../src/main/github/reviews';

const tmp = mkdtempSync(join(tmpdir(), 'brian-review-agent-'));
afterAll(() => execFileSync('rm', ['-rf', tmp]));
const sh = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', '-c', 'init.defaultBranch=main', ...args], { cwd, encoding: 'utf8' });

/** Origin with main and a PR branch that calls a helper defined outside the diff. */
function makeRepo(): { diff: string } {
  const origin = join(tmp, 'origin.git');
  const seed = join(tmp, 'seed');
  execFileSync('mkdir', ['-p', origin, join(seed, 'src')]);
  sh(origin, 'init', '--bare', '-q');
  sh(seed, 'init', '-q');
  writeFileSync(
    join(seed, 'src/limits.ts'),
    'export const MAX = 10;\n// Returns null when over MAX.\nexport function clamp(n: number): number | null {\n  return n > MAX ? null : n;\n}\n',
  );
  writeFileSync(join(seed, 'src/pay.ts'), 'export function pay(n: number) {\n  return n;\n}\n');
  sh(seed, 'add', '.');
  sh(seed, 'commit', '-qm', 'base');
  sh(seed, 'checkout', '-qb', 'feature');
  writeFileSync(join(seed, 'src/pay.ts'), "import { clamp } from './limits';\nexport function pay(n: number) {\n  return clamp(n)! * 2;\n}\n");
  sh(seed, 'commit', '-qam', 'use clamp');
  sh(seed, 'remote', 'add', 'origin', origin);
  sh(seed, 'push', '-q', 'origin', 'main', 'feature');
  const diff = sh(seed, 'diff', 'main', 'feature');
  return { diff };
}
const repo = makeRepo();

const REVIEW = [
  '## Summary',
  'Uses clamp. Risk **medium**.',
  '',
  '## Findings',
  '**should fix** `src/pay.ts:3`: `clamp` returns null over MAX (src/limits.ts:2), so the non-null assertion multiplies null.',
  '',
  '## Verdict',
  '**request changes**: null path.',
  '',
  '```brian-review',
  JSON.stringify({
    event: 'REQUEST_CHANGES',
    body: 'One null-handling issue.',
    comments: [
      {
        path: 'src/pay.ts',
        line: 3,
        side: 'RIGHT',
        kind: 'finding',
        severity: 'should fix',
        body: '`clamp` returns null above MAX; handle it instead of `!`.',
      },
      { path: 'src/pay.ts', line: 1, side: 'RIGHT', kind: 'question', body: 'Should callers ever pass more than MAX?' },
    ],
  }),
  '```',
].join('\n');

describe('review prompt and draft', () => {
  it('sends source files before tests and generated files when over the cap', () => {
    expect([
      fileTier('src/a.ts'),
      fileTier('src/a.test.ts'),
      fileTier('pkg/x_test.go'),
      fileTier('__tests__/b.tsx'),
      fileTier('package-lock.json'),
      fileTier('api/v1.pb.go'),
    ]).toEqual([0, 1, 1, 1, 2, 2]);
    const file = (path: string, n: number) => `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -0,0 +1,${n} @@\n${'+x\n'.repeat(n)}`;
    const diff = [file('src/big_test.go', 400), file('src/core.go', 300), file('src/small.go', 20), file('go.sum', 500)].join('');
    const details: GhPrDetails = { title: 't', body: '', author: 'a', baseRefName: 'main', headRefName: 'f', headRefOid: 's', files: [], commits: [] };
    const { notReviewed, prompt } = buildReviewPrompt({ repo: 'o/r', number: 1, title: 't', url: 'u' }, details, diff, 1500);
    expect(notReviewed).toEqual(['src/big_test.go', 'go.sum']);
    expect(prompt).toContain('diff --git a/src/core.go');
  });

  it('parses line-tied questions as inline comments of kind question', () => {
    const { draft } = parseReviewDraft(REVIEW, diffLineMap(repo.diff), ['src/pay.ts']);
    expect(draft.comments.map((c) => [c.kind, c.anchor, c.severity])).toEqual([
      ['finding', 'line', 'should fix'],
      ['question', 'line', null],
    ]);
  });

  it('passes --effort to claude when set', () => {
    const base = { account: {} as Account, secret: null, model: 'claude-opus-5-5', system: null, history: [], prompt: 'x', resumeSessionId: null };
    expect(claudeArgs({ ...base, effort: 'high' }, 'S')).toEqual(expect.arrayContaining(['--effort', 'high']));
    expect(claudeArgs(base, 'S')).not.toContain('--effort');
  });
});
