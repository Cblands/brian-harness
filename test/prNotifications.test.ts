import { describe, expect, it } from 'vitest';
import { GhClient, type GhPrActivity, type GhSearchPr } from '../src/main/github/client';
import { GitHubPrMonitor } from '../src/main/github/monitor';
import { testDb } from './helpers/db';
import { lightSearch } from './helpers/ghLight';

const T0 = Date.parse('2026-09-28T12:00:00Z');

/** Scripted GitHub: tests mutate `prs` and `activity` between polls. */
class ScriptedGh extends GhClient {
  prs: GhSearchPr[] = [];
  requested = new Set<string>();
  activity = new Map<string, GhPrActivity>();
  activityCalls: string[][] = [];
  constructor() {
    super(async () => '');
  }
  override async login() {
    return 'me';
  }
  /** Light search and details derived from searchPrs (the poll's two steps). */
  light = lightSearch(this);
  override searchPrStubs(q: string) {
    return this.light.searchPrStubs(q);
  }
  override prSnapshots(ids: string[]) {
    return this.light.prSnapshots(ids);
  }
  override async searchPrs(q: string) {
    if (q.includes('review-requested:me')) return this.prs.filter((p) => this.requested.has(p.nodeId));
    if (q.includes('author:me')) return this.prs.filter((p) => p.authorLogin === 'me');
    if (q.includes('team-review-requested:acme/web')) return this.prs.filter((p) => p.authorLogin !== 'me');
    return [];
  }
  override async unresolvedCounts(ids: string[]) {
    return new Map(ids.map((id) => [id, 0]));
  }
  override async prActivity(ids: string[]) {
    this.activityCalls.push(ids);
    return new Map(ids.filter((id) => this.activity.has(id)).map((id) => [id, this.activity.get(id)!]));
  }
}

const base = (n: number, author: string, over: Partial<GhSearchPr> = {}): GhSearchPr => ({
  nodeId: `N${n}`,
  isBot: false,
  mergeable: 'MERGEABLE',
  mergeState: 'CLEAN',
  mergeMethod: 'SQUASH',
  repo: 'acme/web',
  number: n,
  title: `PR ${n}`,
  url: `https://github.com/acme/web/pull/${n}`,
  authorLogin: author,
  isDraft: false,
  createdAt: T0 - 86_400_000,
  updatedAt: T0,
  reviewDecision: 'REVIEW_REQUIRED',
  ciState: 'pass',
  additions: 1,
  deletions: 1,
  changedFiles: 1,
  headRef: 'h',
  baseRef: 'main',
  headSha: 'sha1',
  ...over,
});

const act = (over: Partial<GhPrActivity> = {}): GhPrActivity => ({
  state: 'OPEN',
  reviews: [],
  comments: [],
  issueCommentCount: 0,
  reviewCommentCount: 0,
  ...over,
});

function setup() {
  const { db, repos, tracker } = testDb();
  repos.settings.set('github_teams', JSON.stringify(['acme/web']));
  const gh = new ScriptedGh();
  const notes: { kind: string; title: string; key: string; priority?: string; autoResolveAt?: number | null }[] = [];
  const monitor = new GitHubPrMonitor({
    repos,
    gh,
    notifySetup: () => {},
    onChanged: () => {},
    notifier: {
      notify: (n) => {
        const row = repos.notifications.create(n);
        if (row) notes.push({ kind: n.sourceKind, title: n.title, key: n.dedupeKey!, priority: n.priority, autoResolveAt: n.autoResolveAt });
        return !!row;
      },
    },
    tracker,
  });
  const kinds = () => notes.map((n) => n.kind);
  return { db, repos, gh, monitor, notes, kinds };
}

describe('PR inbox notifications', () => {
  it('first poll only records baselines, even with 150 pending review requests', async () => {
    const { gh, monitor, notes, repos } = setup();
    for (let i = 1; i <= 150; i++) {
      gh.prs.push(base(i, 'teammate'));
      gh.requested.add(`N${i}`);
    }
    gh.prs.push(base(900, 'me'));
    gh.activity.set('N900', act({ comments: [{ id: 'c0', createdAt: T0 - 1000, author: 'alice' }], issueCommentCount: 1 }));
    await monitor.poll();
    expect(notes).toEqual([]);
    expect(repos.prs.activity('acme/web#900')).toMatchObject({ lastCommentId: 'c0', activityAt: expect.any(Number) });
    await monitor.poll();
    expect(notes).toEqual([]);
  });

  it('my PR: approval, changes requested, batched comments, CI failure, conflict — each once', async () => {
    const { gh, monitor, notes, kinds, db } = setup();
    const mine = base(1, 'me');
    gh.prs = [mine];
    gh.activity.set('N1', act());
    await monitor.poll(); // baseline

    // Another account approves; two people comment (plus one comment by me, ignored).
    gh.prs = [{ ...mine, updatedAt: T0 + 60_000 }];
    gh.activity.set(
      'N1',
      act({
        reviews: [{ id: 'R1', state: 'APPROVED', submittedAt: T0 + 10_000, author: 'bob' }],
        comments: [
          { id: 'c1', createdAt: T0 + 20_000, author: 'alice' },
          { id: 'c2', createdAt: T0 + 30_000, author: 'bob' },
          { id: 'c3', createdAt: T0 + 40_000, author: 'me' },
        ],
        issueCommentCount: 3,
      }),
    );
    await monitor.poll();
    expect(notes.map((n) => n.title)).toEqual(['Approved by bob: acme/web#1', '2 new comments from alice, bob: acme/web#1']);

    // Re-poll with nothing new: no duplicates, and no activity call (updatedAt unchanged).
    const callsBefore = gh.activityCalls.length;
    await monitor.poll();
    expect(notes).toHaveLength(2);
    expect(gh.activityCalls.length).toBe(callsBefore);

    // A failing commit is pushed: CI fails once; a later poll with the same head doesn't repeat.
    gh.prs = [{ ...mine, updatedAt: T0 + 120_000, headSha: 'sha2', ciState: 'fail' }];
    await monitor.poll();
    await monitor.poll();
    expect(kinds().filter((k) => k === 'pr_ci_failed')).toHaveLength(1);
    // Pending never notifies; recovery then a new failure on a new head notifies again.
    gh.prs = [{ ...mine, updatedAt: T0 + 180_000, headSha: 'sha3', ciState: 'pending' }];
    await monitor.poll();
    gh.prs = [{ ...mine, updatedAt: T0 + 240_000, headSha: 'sha3', ciState: 'fail' }];
    await monitor.poll();
    expect(kinds().filter((k) => k === 'pr_ci_failed')).toHaveLength(2);

    // Changes requested and a merge conflict.
    gh.prs = [{ ...mine, updatedAt: T0 + 300_000, headSha: 'sha3', ciState: 'fail', mergeable: 'CONFLICTING' }];
    gh.activity.set('N1', act({ reviews: [{ id: 'R2', state: 'CHANGES_REQUESTED', submittedAt: T0 + 290_000, author: 'carol' }] }));
    await monitor.poll();
    expect(kinds().slice(-2).sort()).toEqual(['pr_changes_requested', 'pr_merge_conflict']);
    expect((db.prepare("SELECT COUNT(*) AS n FROM app_events WHERE kind = 'pr_notification'").get() as { n: number }).n).toBe(notes.length);
  });

  it('merged PRs are low priority and auto-resolve after 24 h', async () => {
    const { gh, monitor, notes, repos } = setup();
    gh.prs = [base(1, 'me')];
    gh.activity.set('N1', act());
    await monitor.poll();
    gh.prs = [];
    gh.activity.set('N1', act({ state: 'MERGED' }));
    await monitor.poll();
    expect(notes).toEqual([expect.objectContaining({ kind: 'pr_merged', priority: 'low' })]);
    const now = Date.now();
    expect(repos.notifications.countOpen(now)).toBe(1);
    expect(repos.notifications.countOpen(now + 25 * 3_600_000)).toBe(0);
  });

  it('team PRs: review requested (new or newly assigned) and new team PRs opened since the last poll', async () => {
    const { gh, monitor, kinds, repos } = setup();
    gh.prs = [base(10, 'teammate')];
    await monitor.poll(); // baseline
    gh.requested.add('N10'); // newly assigned to me
    const lastPoll = Number(repos.settings.get('github_last_poll_at'));
    gh.prs.push(base(11, 'teammate', { createdAt: lastPoll + 1000 })); // opened since last poll, not requested
    gh.prs.push(base(12, 'teammate', { createdAt: lastPoll - 5 * 86_400_000 })); // old PR newly visible
    await monitor.poll();
    expect(kinds().sort()).toEqual(['pr_new_team_pr', 'pr_review_requested']);
    await monitor.poll();
    expect(kinds()).toHaveLength(2);
  });

  it('draft team PRs stay quiet until marked ready for review', async () => {
    const { gh, monitor, kinds, notes, repos } = setup();
    gh.prs = [base(10, 'teammate')];
    await monitor.poll(); // baseline
    const lastPoll = Number(repos.settings.get('github_last_poll_at'));
    gh.prs.push(base(20, 'teammate', { isDraft: true, createdAt: lastPoll + 1000 }));
    await monitor.poll();
    expect(kinds()).toEqual([]);
    gh.prs = [base(10, 'teammate'), base(20, 'teammate', { isDraft: false, createdAt: lastPoll + 1000 })];
    await monitor.poll();
    await monitor.poll();
    expect(notes.map((n) => n.title)).toEqual(['Ready for review: acme/web#20']);
  });

  it('bot PRs are excluded by default; turning them on shows them without flooding the inbox', async () => {
    const { gh, monitor, kinds, repos } = setup();
    gh.prs = [base(10, 'teammate')];
    await monitor.poll(); // baseline
    gh.prs.push(base(40, 'dependabot', { isBot: true, updatedAt: T0 - 7 * 86_400_000 }));
    gh.requested.add('N40');
    await monitor.poll();
    expect(repos.prs.get('acme/web#40')).toBeNull();
    expect(kinds()).toEqual([]);
    repos.settings.set('github_include_bots', '1');
    await monitor.poll();
    expect(repos.prs.get('acme/web#40')).toMatchObject({ authorIsBot: true, myReviewRequested: true });
    expect(kinds()).toEqual([]); // old request surfaced by the toggle: no item
    repos.settings.set('github_include_bots', '0');
    await monitor.poll();
    expect(repos.prs.listOpen().map((p) => p.id)).toEqual(['acme/web#10']);
  });

  it('opening the PR resolves its items', async () => {
    const { gh, monitor, repos } = setup();
    gh.prs = [base(1, 'me')];
    gh.activity.set('N1', act());
    await monitor.poll();
    gh.prs = [{ ...base(1, 'me'), headSha: 's2', ciState: 'fail' }];
    await monitor.poll();
    expect(repos.notifications.countOpen(Date.now())).toBe(1);
    expect(repos.notifications.resolveBySource('acme/web#1', 'pr_')).toBe(1);
    expect(repos.notifications.countOpen(Date.now())).toBe(0);
  });
});
