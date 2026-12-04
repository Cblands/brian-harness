import { describe, expect, it } from 'vitest';
import { GhClient, type GhPrActivity, type GhSearchPr, type ReviewRequestInfo } from '../src/main/github/client';
import { GitHubPrMonitor, type PrEvent } from '../src/main/github/monitor';
import { NotificationsSource } from '../src/main/inbox/inbox';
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
  /** Who requested my review per PR; missing = lookup returns nothing (treated as direct). */
  requests = new Map<string, ReviewRequestInfo>();
  requestLookupFails = false;
  override async reviewRequestInfo(ids: string[]) {
    if (this.requestLookupFails) throw new Error('HTTP 502');
    return new Map(ids.filter((id) => this.requests.has(id)).map((id) => [id, this.requests.get(id)!]));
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
    // Toggle off new-team-PR items.
    repos.settings.set('github_inbox_tiers', JSON.stringify({ pr_new_team_pr: 'off' }));
    gh.prs.push(base(13, 'teammate', { createdAt: Date.now() + 1000 }));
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

describe('inbox noise: tiers, bots, starred, direct vs team', () => {
  function setupTiers() {
    const { db, repos, tracker } = testDb();
    repos.settings.set('github_teams', JSON.stringify(['acme/web']));
    const gh = new ScriptedGh();
    const events: PrEvent[] = [];
    let recounts = 0;
    const monitor = new GitHubPrMonitor({
      repos,
      gh,
      notifySetup: () => {},
      onChanged: () => {},
      notifier: { notify: (n) => !!repos.notifications.create(n), changed: () => void recounts++ },
      tracker,
      onEvent: (e) => events.push(e),
    });
    const open = () => repos.notifications.listOpen(Date.now());
    const inbox = new NotificationsSource(repos);
    return { db, repos, gh, monitor, events, open, inbox, recounts: () => recounts };
  }
  const bot = (login: string) => ({ author: login, isBot: true });

  it('bot approvals: one activity row per (PR, reviewer), updated in place, never re-raised per push', async () => {
    const { gh, monitor, open, repos } = setupTiers();
    const mine = base(1, 'me');
    gh.prs = [mine];
    gh.activity.set('N1', act());
    await monitor.poll();
    await monitor.poll(); // baseline for activity
    gh.prs = [{ ...mine, updatedAt: T0 + 60_000 }];
    gh.activity.set('N1', act({ reviews: [{ id: 'R1', state: 'APPROVED', submittedAt: T0 + 50_000, ...bot('cursor') }] }));
    await monitor.poll();
    // Push, cursor re-approves.
    gh.prs = [{ ...mine, updatedAt: T0 + 120_000, headSha: 'sha2' }];
    gh.activity.set('N1', act({ reviews: [{ id: 'R2', state: 'APPROVED', submittedAt: T0 + 110_000, ...bot('cursor') }] }));
    await monitor.poll();
    let rows = open().filter((n) => n.sourceKind === 'pr_bot_review');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ tier: 'activity', title: 'Approved by cursor: acme/web#1', updatedAt: expect.any(Number) });
    // Seen stays seen: a third approval updates the row but doesn't re-raise it.
    repos.notifications.markRead(rows[0]!.id);
    gh.prs = [{ ...mine, updatedAt: T0 + 180_000, headSha: 'sha3' }];
    gh.activity.set('N1', act({ reviews: [{ id: 'R3', state: 'APPROVED', submittedAt: T0 + 170_000, ...bot('cursor') }] }));
    await monitor.poll();
    rows = open().filter((n) => n.sourceKind === 'pr_bot_review');
    expect(rows).toHaveLength(0);
    expect(open().filter((n) => n.tier === 'attention')).toEqual([]);
  });

  it('bot comments on my PR: one coalesced attention row with a Review comments action; pr_new_comment still emitted', async () => {
    const { gh, monitor, open, events, inbox, repos } = setupTiers();
    const mine = base(1, 'me');
    gh.prs = [mine];
    gh.activity.set('N1', act());
    await monitor.poll();
    await monitor.poll();
    gh.prs = [{ ...mine, updatedAt: T0 + 60_000 }];
    gh.activity.set(
      'N1',
      act({
        comments: [
          { id: 'c1', createdAt: T0 + 10_000, ...bot('coderabbitai') },
          { id: 'c2', createdAt: T0 + 20_000, ...bot('coderabbitai') },
        ],
      }),
    );
    await monitor.poll();
    gh.prs = [{ ...mine, updatedAt: T0 + 120_000 }];
    gh.activity.set('N1', act({ comments: [{ id: 'c3', createdAt: T0 + 100_000, ...bot('cursor') }] }));
    await monitor.poll();
    const rows = open().filter((n) => n.sourceKind === 'pr_bot_comments');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      tier: 'attention',
      title: '3 bot comments awaiting comment review: acme/web#1',
      meta: { count: 3, bots: ['coderabbitai', 'cursor'] },
    });
    expect(open().some((n) => n.sourceKind === 'pr_new_comment')).toBe(false);
    expect(inbox.list(Date.now()).find((i) => i.sourceKind === 'pr_bot_comments')).toMatchObject({
      actions: expect.arrayContaining(['review_comments']),
      prId: 'acme/web#1',
    });
    expect(events.filter((e) => e.kind === 'pr_new_comment' && e.bot).map((e) => e.count)).toEqual([2, 1]);
    // After the row is dealt with, new bot comments start a fresh row.
    repos.notifications.markRead(rows[0]!.id);
    gh.prs = [{ ...mine, updatedAt: T0 + 180_000 }];
    gh.activity.set('N1', act({ comments: [{ id: 'c4', createdAt: T0 + 170_000, ...bot('coderabbitai') }] }));
    await monitor.poll();
    expect(
      open()
        .filter((n) => n.sourceKind === 'pr_bot_comments')
        .map((n) => n.title),
    ).toEqual(['1 bot comment awaiting comment review: acme/web#1']);
  });

  it('review requests: direct → attention, team-slug → activity, requested by a bot → activity, unknown → attention', async () => {
    const { gh, monitor, open } = setupTiers();
    gh.prs = [base(10, 'alice'), base(11, 'bob'), base(12, 'carol'), base(13, 'dan')];
    await monitor.poll();
    gh.requests.set('N10', { direct: true, team: null, actor: 'alice', actorIsBot: false });
    gh.requests.set('N11', { direct: false, team: 'acme/web', actor: 'bob', actorIsBot: false });
    gh.requests.set('N12', { direct: true, team: null, actor: 'reviewer-bot', actorIsBot: true });
    for (const n of ['N10', 'N11', 'N12', 'N13']) gh.requested.add(n);
    gh.prs = gh.prs.map((p) => ({ ...p, updatedAt: Date.now() }));
    await monitor.poll();
    const byPr = Object.fromEntries(open().map((n) => [n.sourceId, [n.sourceKind, n.tier]]));
    expect(byPr).toEqual({
      'acme/web#10': ['pr_review_requested', 'attention'],
      'acme/web#11': ['pr_review_requested_team', 'activity'],
      'acme/web#12': ['pr_review_requested', 'activity'],
      'acme/web#13': ['pr_review_requested', 'attention'], // no info: never hide a real request
    });
    expect(open().find((n) => n.sourceId === 'acme/web#11')!.title).toBe('Review requested from acme/web: acme/web#11');
  });

  it('a failed request lookup falls back to attention and reports the error', async () => {
    const { gh, monitor, open } = setupTiers();
    gh.prs = [base(10, 'alice')];
    await monitor.poll();
    gh.requestLookupFails = true;
    gh.requested.add('N10');
    gh.prs = [{ ...base(10, 'alice'), updatedAt: Date.now() }];
    await monitor.poll();
    expect(open().map((n) => [n.sourceKind, n.tier])).toEqual([['pr_review_requested', 'attention']]);
    expect(monitor.status().lastPollError).toMatch(/Review-request lookup failed/);
  });

  it('starred teammates: new PR, approvals and comments go to attention; others stay activity; the switch turns it off', async () => {
    const { gh, monitor, open, repos } = setupTiers();
    repos.settings.set('github_starred', JSON.stringify(['erin']));
    gh.prs = [base(10, 'teammate')];
    await monitor.poll();
    const lastPoll = Number(repos.settings.get('github_last_poll_at'));
    gh.prs.push(base(20, 'erin', { createdAt: lastPoll + 1000 }), base(21, 'frank', { createdAt: lastPoll + 1000 }));
    gh.activity.set('N20', act());
    await monitor.poll();
    expect(Object.fromEntries(open().map((n) => [n.sourceId, n.tier]))).toEqual({ 'acme/web#20': 'attention', 'acme/web#21': 'activity' });
    // Approval and comment on erin's PR (people, not bots).
    gh.prs = gh.prs.map((p) => (p.number === 20 ? { ...p, updatedAt: T0 + 60_000 } : p));
    gh.activity.set(
      'N20',
      act({
        reviews: [{ id: 'R9', state: 'APPROVED', submittedAt: T0 + 50_000, author: 'gina' }],
        comments: [
          { id: 'c9', createdAt: T0 + 55_000, author: 'hal' },
          { id: 'c10', createdAt: T0 + 56_000, ...bot('coderabbitai') },
        ],
      }),
    );
    await monitor.poll();
    const erin = open()
      .filter((n) => n.sourceId === 'acme/web#20')
      .map((n) => [n.sourceKind, n.tier]);
    expect(erin).toEqual(
      expect.arrayContaining([
        ['pr_approved', 'attention'],
        ['pr_new_comment', 'attention'],
      ]),
    );
    expect(open().some((n) => n.title.includes('coderabbitai'))).toBe(false);
    // With the switch off, a starred teammate's new PR is ordinary activity.
    repos.settings.set('github_starred_attention', '0');
    const lp = Number(repos.settings.get('github_last_poll_at'));
    gh.prs.push(base(22, 'erin', { createdAt: lp + 1000 }));
    await monitor.poll();
    expect(open().find((n) => n.sourceId === 'acme/web#22')!.tier).toBe('activity');
  });

  it('approval → activity; once approved and mergeable → one "ready to merge" attention item replacing it', async () => {
    const { gh, monitor, open } = setupTiers();
    const mine = base(1, 'me', { mergeState: 'BLOCKED', reviewDecision: 'REVIEW_REQUIRED' });
    gh.prs = [mine];
    gh.activity.set('N1', act());
    await monitor.poll();
    await monitor.poll();
    gh.prs = [{ ...mine, updatedAt: T0 + 60_000 }];
    gh.activity.set('N1', act({ reviews: [{ id: 'R1', state: 'APPROVED', submittedAt: T0 + 50_000, author: 'bob' }] }));
    await monitor.poll(); // still blocked (e.g. a required check running)
    expect(open().map((n) => [n.sourceKind, n.tier])).toEqual([['pr_approved', 'activity']]);
    gh.prs = [{ ...mine, updatedAt: T0 + 120_000, mergeState: 'CLEAN', reviewDecision: 'APPROVED' }];
    await monitor.poll();
    await monitor.poll();
    expect(open().map((n) => [n.sourceKind, n.tier, n.title])).toEqual([['pr_ready_to_merge', 'attention', 'Ready to merge: acme/web#1']]);
  });

  it('the badge counts attention only; "off" creates nothing', async () => {
    const { gh, monitor, open, inbox, repos } = setupTiers();
    repos.settings.set('github_inbox_tiers', JSON.stringify({ pr_merged: 'off' }));
    gh.prs = [base(1, 'me'), base(2, 'me'), base(10, 'teammate')];
    gh.activity.set('N1', act());
    gh.activity.set('N2', act());
    await monitor.poll();
    gh.requests.set('N10', { direct: false, team: 'acme/web', actor: 'x', actorIsBot: false });
    gh.requested.add('N10');
    gh.prs = [
      { ...base(1, 'me'), headSha: 's2', ciState: 'fail', updatedAt: Date.now() },
      { ...base(10, 'teammate'), updatedAt: Date.now() },
    ]; // #2 merged
    gh.activity.set('N2', act({ state: 'MERGED' }));
    await monitor.poll();
    expect(
      open()
        .map((n) => [n.sourceKind, n.tier])
        .sort(),
    ).toEqual([
      ['pr_ci_failed', 'attention'],
      ['pr_review_requested_team', 'activity'],
    ]);
    expect(inbox.count(Date.now())).toBe(1);
    expect(inbox.list(Date.now())).toHaveLength(2);
  });
});

describe('review request lookup', () => {
  it('parses direct vs team and bot requesters; empty history is unknown', async () => {
    const node = (id: string, events: unknown[]) => ({ id, timelineItems: { nodes: events } });
    const gh = new GhClient(
      async () => '',
      async () =>
        JSON.stringify({
          data: {
            nodes: [
              node('A', [
                { actor: { __typename: 'User', login: 'alice' }, requestedReviewer: { __typename: 'Team', slug: 'web' } },
                { actor: { __typename: 'User', login: 'alice' }, requestedReviewer: { __typename: 'User', login: 'Me' } },
              ]),
              node('B', [{ actor: { __typename: 'User', login: 'bob' }, requestedReviewer: { __typename: 'Team', slug: 'web' } }]),
              node('C', [{ actor: { __typename: 'Bot', login: 'assign-bot' }, requestedReviewer: { __typename: 'User', login: 'me' } }]),
              node('D', []),
            ],
          },
        }),
    );
    const info = await gh.reviewRequestInfo(['A', 'B', 'C', 'D'], 'me');
    expect(Object.fromEntries(info)).toEqual({
      A: { direct: true, team: null, actor: 'alice', actorIsBot: false },
      B: { direct: false, team: 'web', actor: 'bob', actorIsBot: false },
      C: { direct: true, team: null, actor: 'assign-bot', actorIsBot: true },
    });
  });
});
