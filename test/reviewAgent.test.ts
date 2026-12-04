import { describe, expect, it } from 'vitest';
import type { Account } from '@shared/types';
import { claudeArgs } from '../src/main/backends/claude-cli';
import type { GhPrDetails } from '../src/main/github/client';
import { buildReviewPrompt, fileTier } from '../src/main/github/reviews';

describe('review prompt', () => {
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

  it('passes --effort to claude when set', () => {
    const base = { account: {} as Account, secret: null, model: 'claude-opus-5-5', system: null, history: [], prompt: 'x', resumeSessionId: null };
    expect(claudeArgs({ ...base, effort: 'high' }, 'S')).toEqual(expect.arrayContaining(['--effort', 'high']));
    expect(claudeArgs(base, 'S')).not.toContain('--effort');
  });
});
