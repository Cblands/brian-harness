import { describe, expect, it } from 'vitest';
import { buildFixPrompt } from '@shared/agentPrompt';
import type { ReviewThread } from '@shared/types';

const thread = (id: string, path: string | null, line: number | null, body: string, extra: Partial<ReviewThread> = {}): ReviewThread => ({
  id,
  path,
  line,
  isOutdated: false,
  diffHunk: null,
  comments: [{ author: 'bob', body, createdAt: 1, url: `https://github.com/o/r/pull/5#discussion_${id}` }],
  ...extra,
});

describe('coding-agent prompt from a comment review', () => {
  it('lists code-change threads first with the comment, context and suggestion, and asks for validation, no commits, and per-thread replies', () => {
    const p = buildFixPrompt({ repo: 'o/r', number: 5, title: 'Pay', url: 'https://github.com/o/r/pull/5', headRef: 'pay', baseRef: 'main' }, [
      { label: 'T1', thread: thread('a', 'src/a.ts', 3, 'Nit: rename x'), kind: 'reply', rationale: 'Naming preference', reply: 'Kept x to match the API.' },
      {
        label: 'T2',
        thread: thread('b', 'src/pay.ts', 42, 'Handle the nil case?\nIt crashes on empty carts.', {
          isOutdated: true,
          diffHunk: '@@ -40,3 +40,4 @@\n+charge(p)',
        }),
        kind: 'change_code',
        rationale: 'p can be nil when the cart is empty',
        reply: 'Added a nil guard.',
      },
    ]);
    expect(p.indexOf('### T2 · src/pay.ts:42 (outdated')).toBeLessThan(p.indexOf('### T1 · src/a.ts:3'));
    expect(p).toContain('branch `pay` (base `main`)');
    expect(p).toContain('git switch pay');
    expect(p).toContain('> Handle the nil case?\n> It crashes on empty carts.');
    expect(p).toContain('```diff\n@@ -40,3 +40,4 @@\n+charge(p)\n```');
    expect(p).toContain('Suggested handling: **Code change**: p can be nil when the cart is empty');
    expect(p).toContain('Draft reply: "Added a nil guard."');
    expect(p).toContain('Decide whether the comment is right');
    expect(p).toContain('Do not commit or push.');
    expect(p).toContain('https://github.com/o/r/pull/5#discussion_b');
  });
});
