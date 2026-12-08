import { describe, expect, it } from 'vitest';
import { isQuiet } from '@shared/quietHours';
import { GhClient, type GhPrActivity, type GhSearchPr } from '../src/main/github/client';
import { GitHubPrMonitor } from '../src/main/github/monitor';
import { Inbox, NotificationsSource } from '../src/main/inbox/inbox';
import { testDb } from './helpers/db';
import { lightSearch } from './helpers/ghLight';

const T0 = Date.parse('2026-09-28T12:00:00Z');

class Gh extends GhClient {
  prs: GhSearchPr[] = [];
  requested = new Set<string>();
  activity = new Map<string, GhPrActivity>();
  unresolved = new Map<string, number>();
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
    return [];
  }
  override async unresolvedCounts(ids: string[]) {
    return new Map(ids.map((id) => [id, this.unresolved.get(id) ?? 0]));
  }
  override async prActivity(ids: string[]) {
    return new Map(ids.filter((id) => this.activity.has(id)).map((id) => [id, this.activity.get(id)!]));
  }
  override async reviewRequestInfo() {
    return new Map();
  }
}

const pr = (n: number, author: string, over: Partial<GhSearchPr> = {}): GhSearchPr => ({
  nodeId: `N${n}`,
  isBot: false,
  mergeable: 'MERGEABLE',
  mergeState: 'BLOCKED',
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
  const { db, repos } = testDb();
  const gh = new Gh();
  const monitor = new GitHubPrMonitor({ repos, gh, notifySetup: () => {}, onChanged: () => {}, notifier: { notify: (n) => !!repos.notifications.create(n) } });
  const inbox = new Inbox([new NotificationsSource(repos)], () => {});
  return { db, repos, gh, monitor, inbox };
}

describe('one inbox row per PR', () => {
  it('folds a PR’s events into one row (highest tier, summary, drawer) and resolves them together', async () => {
    const { repos, gh, monitor, inbox } = setup();
    gh.prs = [pr(1, 'me')];
    gh.activity.set('N1', act());
    await monitor.poll();
    gh.prs = [pr(1, 'me', { ciState: 'fail', updatedAt: T0 + 1000, headSha: 'sha2' })];
    gh.activity.set('N1', act({ reviews: [{ id: 'R1', state: 'APPROVED', submittedAt: T0 + 500, author: 'bob', isBot: false }] }));
    await monitor.poll();
    const items = inbox.list();
    expect(items).toHaveLength(1);
    const [row] = items;
    expect(row).toMatchObject({
      id: 'notification:pr:acme/web#1',
      title: 'acme/web#1: PR 1',
      tier: 'attention',
      sourceKind: 'pr_ci_failed',
      resolveLabel: 'Ack',
    });
    expect(row!.body).toContain('CI failed');
    expect(row!.body).toContain('approved by bob');
    expect(row!.events!.map((e) => e.kind).sort()).toEqual(['pr_approved', 'pr_ci_failed']);
    expect(row!.mute).toMatchObject({ prId: 'acme/web#1' });
    expect(inbox.count()).toBe(1); // one attention row, however many events
    inbox.opened(row!.id);
    expect(repos.notifications.learn(0).find((x) => x.kind === 'pr_ci_failed')).toMatchObject({ raised: 1, opened: 1 });
    inbox.resolve(row!.id);
    expect(inbox.list()).toEqual([]);
  });

  it('auto-resolves on state change: new head clears CI failed; a withdrawn request clears it; all threads resolved clears comments; merged clears everything', async () => {
    const { repos, gh, monitor, inbox } = setup();
    gh.prs = [pr(1, 'me'), pr(2, 'bob')];
    gh.activity.set('N1', act());
    await monitor.poll();
    // CI fails, bob comments, and my review is requested on #2.
    gh.prs = [pr(1, 'me', { ciState: 'fail', updatedAt: T0 + 1000 }), pr(2, 'bob', { updatedAt: Date.now() })];
    gh.requested.add('N2');
    gh.unresolved.set('N1', 1);
    gh.activity.set('N1', act({ comments: [{ id: 'C1', author: 'bob', createdAt: T0 + 900, isBot: false }] as never }));
    await monitor.poll();
    const kinds = () =>
      repos.notifications
        .listOpen(Date.now())
        .map((n) => n.sourceKind)
        .sort();
    expect(kinds()).toEqual(['pr_ci_failed', 'pr_new_comment', 'pr_review_requested']);
    // A new commit, the request withdrawn, and the thread resolved.
    gh.prs = [pr(1, 'me', { ciState: 'pending', headSha: 'sha2', updatedAt: T0 + 2000 }), pr(2, 'bob', { updatedAt: Date.now() + 1000 })];
    gh.requested.clear();
    gh.unresolved.set('N1', 0);
    await monitor.poll();
    expect(kinds()).toEqual([]);
    // Merged: every row about the PR goes (the merged FYI itself is the only one left).
    gh.prs = [pr(1, 'me', { ciState: 'fail', headSha: 'sha3', updatedAt: T0 + 3000 })];
    await monitor.poll();
    expect(kinds()).toEqual(['pr_ci_failed']);
    gh.prs = [];
    gh.activity.set('N1', act({ state: 'MERGED' }));
    await monitor.poll();
    expect(kinds()).toEqual(['pr_merged']);
    expect(inbox.count()).toBe(0); // merged is activity
  });
});

describe('mutes and quiet hours', () => {
  it('matches a PR by id, repo or author, respects expiry, and demotes open rows', () => {
    const { repos } = setup();
    const now = Date.now();
    repos.mutes.add('author', 'Cursor', null);
    repos.mutes.add('repo', 'acme/noise', now + 60_000);
    expect(repos.mutes.matches({ prId: 'x/y#1', repo: 'x/y', author: 'cursor' })).toBe(true);
    expect(repos.mutes.matches({ prId: 'acme/noise#2', repo: 'acme/noise', author: 'bob' })).toBe(true);
    expect(repos.mutes.matches({ prId: 'acme/noise#2', repo: 'acme/noise', author: 'bob' }, now + 120_000)).toBe(false);
    expect(repos.mutes.matches({ prId: 'acme/web#3', repo: 'acme/web', author: 'bob' })).toBe(false);
    // Muting the same thing again gives the one mute a new end: a month, or none.
    repos.mutes.add('repo', 'acme/noise', now + 30 * 86_400_000);
    expect(repos.mutes.matches({ prId: 'acme/noise#2', repo: 'acme/noise', author: 'bob' }, now + 29 * 86_400_000)).toBe(true);
    repos.mutes.add('repo', 'acme/noise', null);
    expect(repos.mutes.matches({ prId: 'acme/noise#2', repo: 'acme/noise', author: 'bob' }, now + 3650 * 86_400_000)).toBe(true);
    expect(repos.mutes.list().filter((m) => m.value === 'acme/noise')).toEqual([expect.objectContaining({ kind: 'repo', until: null })]);
    repos.notifications.create({
      sourceKind: 'pr_ci_failed',
      sourceId: 'acme/web#3',
      title: 't',
      target: { view: 'prs', prId: 'acme/web#3' },
      tier: 'attention',
    });
    expect(repos.notifications.demotePrs(['acme/web#3'])).toBe(1);
    expect(repos.notifications.countOpen(Date.now(), 'attention')).toBe(0);
  });

  it('quiet hours span midnight and cover weekends', () => {
    const q = { enabled: true, start: '19:00', end: '08:00', weekends: true };
    const at = (iso: string) => new Date(iso);
    expect(isQuiet(q, at('2026-09-29T22:30:00'))).toBe(true); // Tuesday night
    expect(isQuiet(q, at('2026-09-29T07:59:00'))).toBe(true);
    expect(isQuiet(q, at('2026-09-29T12:00:00'))).toBe(false);
    expect(isQuiet(q, at('2026-10-03T12:00:00'))).toBe(true); // Saturday
    expect(isQuiet({ ...q, weekends: false }, at('2026-10-03T12:00:00'))).toBe(false);
    expect(isQuiet({ ...q, enabled: false }, at('2026-09-29T22:30:00'))).toBe(false);
  });
});
