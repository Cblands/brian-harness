import { describe, expect, it } from 'vitest';
import { issueRef, parseIssueRef } from '@shared/issues';
import { GhClient } from '../src/main/github/client';

describe('naming an issue', () => {
  it('reads a pasted link or a short reference, and nothing else', () => {
    expect(parseIssueRef('https://github.com/acme/web/issues/12')).toEqual({ repo: 'acme/web', number: 12 });
    expect(parseIssueRef('  https://github.com/acme/web.site/issues/12#issuecomment-99 ')).toEqual({ repo: 'acme/web.site', number: 12 });
    expect(parseIssueRef('acme/web#12')).toEqual({ repo: 'acme/web', number: 12 });
    expect(issueRef({ repo: 'acme/web', number: 12 })).toBe('acme/web#12');
    // A pull request is not an issue; another site is not GitHub; a number alone names no repository.
    expect(parseIssueRef('https://github.com/acme/web/pull/12')).toBeNull();
    expect(parseIssueRef('https://git.acme.test/acme/web/issues/12')).toBeNull();
    expect(parseIssueRef('https://github.com/acme/web/issues/12/../../pull/3')).toEqual({ repo: 'acme/web', number: 12 });
    expect(parseIssueRef('#12')).toBeNull();
    expect(parseIssueRef('acme/web#0')).toBeNull();
    expect(parseIssueRef('acme/web#12 --repo other/one')).toBeNull();
  });
});

describe('reading issues through gh', () => {
  const raw = {
    number: 12,
    title: 'Totals are wrong for a refund',
    body: 'A refund is added, not subtracted.',
    state: 'OPEN',
    url: 'https://github.com/acme/web/issues/12',
    author: { login: 'erin' },
    labels: [{ name: 'bug' }],
    assignees: [{ login: 'me' }],
    comments: [
      { author: { login: 'sam' }, body: 'Seen on the March invoice too.', createdAt: '2026-11-02T10:00:00Z' },
      { author: null, body: '', createdAt: null },
    ],
    createdAt: '2026-11-01T09:00:00Z',
    updatedAt: '2026-11-02T10:00:00Z',
  };

  it('reads one issue with its comments, as plain fields', async () => {
    const calls: string[][] = [];
    const gh = new GhClient(
      async () => '',
      async (args) => {
        calls.push(args);
        return JSON.stringify(raw);
      },
    );
    const issue = await gh.issue('acme/web', 12);
    expect(calls[0]!.slice(0, 5)).toEqual(['issue', 'view', '12', '--repo', 'acme/web']);
    expect(issue).toEqual({
      repo: 'acme/web',
      number: 12,
      title: 'Totals are wrong for a refund',
      body: 'A refund is added, not subtracted.',
      state: 'open',
      url: 'https://github.com/acme/web/issues/12',
      author: 'erin',
      labels: ['bug'],
      assignees: ['me'],
      comments: [
        { author: 'sam', body: 'Seen on the March invoice too.', createdAt: Date.parse('2026-11-02T10:00:00Z') },
        { author: null, body: '', createdAt: 0 },
      ],
      createdAt: Date.parse('2026-11-01T09:00:00Z'),
      updatedAt: Date.parse('2026-11-02T10:00:00Z'),
    });
  });

  it('refuses a number that is a pull request: gh answers for those too', async () => {
    const gh = new GhClient(
      async () => '',
      async () => JSON.stringify({ ...raw, state: 'MERGED', url: 'https://github.com/acme/web/pull/12' }),
    );
    await expect(gh.issue('acme/web', 12)).rejects.toThrow('acme/web#12 is a pull request, not an issue');
  });

  it('lists the open issues assigned to me in the given repositories, newest change first, without pull requests', async () => {
    const calls: string[][] = [];
    const stub = (repo: string, number: number, updatedAt: string, isPullRequest = false) => ({
      number,
      title: `Issue ${number}`,
      url: `https://github.com/${repo}/${isPullRequest ? 'pull' : 'issues'}/${number}`,
      repository: { name: repo.split('/')[1], nameWithOwner: repo },
      author: { login: 'erin' },
      labels: [{ name: 'bug' }],
      updatedAt,
      isPullRequest,
    });
    const gh = new GhClient(
      async () => '',
      async (args) => {
        calls.push(args);
        return JSON.stringify(
          calls.length === 1
            ? [stub('acme/web', 3, '2026-11-01T00:00:00Z'), stub('acme/web', 4, '2026-11-03T00:00:00Z', true)]
            : [stub('acme/r20', 9, '2026-11-02T00:00:00Z')],
        );
      },
    );
    const repos = [...Array.from({ length: 20 }, (_, i) => `acme/r${i}`), 'acme/r20', 'not a repo', '--limit=1'];
    const list = await gh.assignedIssues(repos);
    // Twenty repositories to a search; names that are not `owner/name` never reach the command line.
    expect(calls).toHaveLength(2);
    expect(calls[0]!.filter((a) => a === '--repo')).toHaveLength(20);
    expect(calls[1]!.filter((a, i) => calls[1]![i - 1] === '--repo')).toEqual(['acme/r20']);
    expect(calls.flat()).not.toContain('--limit=1');
    expect(calls[0]!.slice(0, 6)).toEqual(['search', 'issues', '--assignee', '@me', '--state', 'open']);
    expect(list.map((i) => [i.repo, i.number])).toEqual([
      ['acme/r20', 9],
      ['acme/web', 3],
    ]);
    expect(list[0]).toMatchObject({ title: 'Issue 9', author: 'erin', labels: ['bug'], updatedAt: Date.parse('2026-11-02T00:00:00Z') });
    expect(
      await new GhClient(
        async () => '',
        async () => '[]',
      ).assignedIssues([]),
    ).toEqual([]);
  });
});
