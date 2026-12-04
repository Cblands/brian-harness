import { describe, expect, it } from 'vitest';
import { GhClient } from '../src/main/github/client';

describe('PR reviewers behind the review chip', () => {
  it('splits approvals, change requests, dismissals and pending requests; newest first; bots flagged', async () => {
    let sent: string[] = [];
    const gh = new GhClient(
      async () => '',
      async (args) => {
        sent = args;
        return JSON.stringify({
          data: {
            node: {
              reviewDecision: 'APPROVED',
              latestOpinionatedReviews: {
                nodes: [
                  {
                    state: 'APPROVED',
                    submittedAt: '2026-09-29T10:00:00Z',
                    url: 'https://github.com/o/r/pull/5#pullrequestreview-1',
                    author: { __typename: 'User', login: 'alice' },
                  },
                  { state: 'APPROVED', submittedAt: '2026-09-29T12:00:00Z', url: null, author: { __typename: 'Bot', login: 'cursor' } },
                  { state: 'CHANGES_REQUESTED', submittedAt: '2026-09-28T09:00:00Z', url: null, author: { __typename: 'User', login: 'bob' } },
                  { state: 'DISMISSED', submittedAt: '2026-09-27T09:00:00Z', url: null, author: { __typename: 'User', login: 'carol' } },
                  { state: 'APPROVED', submittedAt: null, url: null, author: null },
                ],
              },
              reviewRequests: {
                nodes: [
                  { requestedReviewer: { __typename: 'User', login: 'dan' } },
                  { requestedReviewer: { __typename: 'Team', slug: 'web', organization: { login: 'acme' } } },
                  { requestedReviewer: null },
                ],
              },
            },
          },
        });
      },
    );
    const r = await gh.prReviewers('PR_node');
    expect(sent).toEqual(expect.arrayContaining(['-f', 'id=PR_node']));
    expect(r.decision).toBe('APPROVED');
    expect(r.approved.map((x) => [x.login, x.isBot])).toEqual([
      ['cursor', true],
      ['alice', false],
    ]);
    expect(r.approved[1]).toMatchObject({ url: 'https://github.com/o/r/pull/5#pullrequestreview-1', at: Date.parse('2026-09-29T10:00:00Z') });
    expect(r.changesRequested.map((x) => x.login)).toEqual(['bob']);
    expect(r.dismissed.map((x) => x.login)).toEqual(['carol']);
    expect(r.requested).toEqual([
      { name: 'dan', team: false },
      { name: 'acme/web', team: true },
    ]);
  });
});
