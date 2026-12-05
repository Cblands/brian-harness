import { afterEach, describe, expect, it, vi } from 'vitest';
import { GhClient, GhError, mapLimit, type GhSearchPr } from '../src/main/github/client';
import { DETAILS_TTL_MS, GitHubPrMonitor, STALE_PER_POLL } from '../src/main/github/monitor';
import { testDb } from './helpers/db';
import { lightSearch } from './helpers/ghLight';

const T0 = Date.parse('2026-10-29T12:00:00Z');

class Gh extends GhClient {
  prs: GhSearchPr[] = [];
  constructor() {
    super(async () => '');
  }
  override async login() {
    return 'me';
  }
  light = lightSearch(this);
  override searchPrStubs(q: string) {
    return this.light.searchPrStubs(q);
  }
  override prSnapshots(ids: string[]) {
    return this.light.prSnapshots(ids);
  }
  override async searchPrs(q: string) {
    if (q.includes('author:me')) return this.prs.filter((p) => p.authorLogin === 'me');
    if (q.includes('team-review-requested:acme/web')) return this.prs.filter((p) => p.authorLogin !== 'me');
    return [];
  }
  override async unresolvedCounts(ids: string[]) {
    return new Map(ids.map((id) => [id, 0]));
  }
  override async prActivity() {
    return new Map();
  }
  override async reviewRequestInfo() {
    return new Map();
  }
}

function pr(n: number, over: Partial<GhSearchPr> = {}): GhSearchPr {
  return {
    nodeId: `PR_${n}`,
    isBot: false,
    mergeable: 'MERGEABLE',
    mergeState: 'CLEAN',
    mergeMethod: 'SQUASH',
    repo: 'acme/web',
    number: n,
    title: `PR ${n}`,
    url: `https://github.com/acme/web/pull/${n}`,
    authorLogin: 'teammate',
    isDraft: false,
    createdAt: T0 - 86_400_000,
    updatedAt: T0 - 3_600_000,
    reviewDecision: null,
    ciState: 'pass',
    additions: 1,
    deletions: 1,
    changedFiles: 1,
    headRef: `b${n}`,
    baseRef: 'main',
    headSha: `sha${n}`,
    labels: [],
    ...over,
  };
}

function setup() {
  const { repos, tracker } = testDb();
  repos.settings.set('github_teams', JSON.stringify(['acme/web']));
  const gh = new Gh();
  /** What the monitor told the windows: that the list changed, or only that a poll moved on. */
  const told = { changed: 0, polled: 0 };
  const monitor = new GitHubPrMonitor({
    repos,
    gh,
    notifySetup: () => {},
    onChanged: () => told.changed++,
    onPolled: () => told.polled++,
    notifier: { notify: () => false },
    tracker,
  });
  /** Node ids whose details the last poll fetched. */
  const fetched = () => (gh.light.calls.at(-1) ?? []).slice().sort();
  return { repos, gh, monitor, fetched, told };
}

afterEach(() => vi.useRealTimers());

// A poll reports up to six times (start, list, two batches of comment counts, end) and the windows
// answer "changed" by loading the whole list again. Most polls find nothing new.
describe('PR polling: what the windows are told', () => {
  it('says the list changed only when what it shows changed, and otherwise only that a poll moved on', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(T0);
    const { repos, gh, monitor, told } = setup();
    gh.prs = [pr(1, { authorLogin: 'me' }), pr(2)];
    await monitor.poll();
    // The first poll: an empty list when it starts, the rows when the list is in, then the comment counts.
    expect(told.changed).toBe(3);
    const first = { ...told };

    vi.setSystemTime(T0 + 60_000);
    await monitor.poll();
    expect(told.changed).toBe(first.changed); // nothing new: the list is not sent again
    expect(told.polled).toBeGreaterThanOrEqual(first.polled + 2); // the status is: polling, then done

    vi.setSystemTime(T0 + 120_000);
    gh.prs[1] = pr(2, { updatedAt: T0 + 90_000, reviewDecision: 'APPROVED' });
    await monitor.poll();
    expect(told.changed).toBe(first.changed + 1);
    expect(repos.prs.get('acme/web#2')!.reviewDecision).toBe('APPROVED');

    vi.setSystemTime(T0 + 180_000);
    gh.prs = [pr(1, { authorLogin: 'me' })]; // #2 was merged or closed
    await monitor.poll();
    expect(told.changed).toBe(first.changed + 2);
  });

  it('says the list changed when a comment count did', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(T0);
    const { gh, monitor, told } = setup();
    gh.prs = [pr(1, { authorLogin: 'me' })];
    await monitor.poll();
    const before = told.changed;
    gh.unresolvedCounts = async (ids: string[]) => new Map(ids.map((id) => [id, 2]));
    vi.setSystemTime(T0 + 60_000);
    await monitor.poll();
    expect(told.changed).toBe(before + 1);
  });
});

describe('PR polling: light searches, details only where needed', () => {
  it('fetches details for new, changed, mine, pending-CI and unknown-mergeability PRs, and others every 30 minutes', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(T0);
    const { repos, gh, monitor, fetched } = setup();
    gh.prs = [pr(1, { authorLogin: 'me' }), pr(2), pr(3), pr(4, { ciState: 'pending' }), pr(5, { mergeable: 'UNKNOWN' })];
    await monitor.poll();
    expect(fetched()).toEqual(['PR_1', 'PR_2', 'PR_3', 'PR_4', 'PR_5']); // first poll: everything

    gh.light.calls.length = 0;
    vi.setSystemTime(T0 + 60_000);
    gh.prs[2] = pr(3, { updatedAt: T0 + 30_000, reviewDecision: 'APPROVED' }); // changed on GitHub
    await monitor.poll();
    expect(fetched()).toEqual(['PR_1', 'PR_3', 'PR_4', 'PR_5']); // PR_2 unchanged: its stored row is reused
    expect(repos.prs.get('acme/web#3')!.reviewDecision).toBe('APPROVED');
    expect(repos.prs.get('acme/web#2')!.closedAt).toBeNull(); // reused rows stay open

    vi.setSystemTime(T0 + DETAILS_TTL_MS + 120_000);
    await monitor.poll();
    expect(fetched()).toContain('PR_2'); // stale: CI and mergeability refreshed
  });

  it('spreads stale refreshes: at most STALE_PER_POLL a poll, oldest first, until all are fresh', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(T0);
    const { gh, monitor, fetched } = setup();
    gh.prs = Array.from({ length: 150 }, (_, i) => pr(i + 1));
    await monitor.poll();
    expect(fetched()).toHaveLength(150);
    vi.setSystemTime(T0 + DETAILS_TTL_MS + 60_000);
    const seen = new Set<string>();
    for (const expected of [STALE_PER_POLL, STALE_PER_POLL, 150 - 2 * STALE_PER_POLL]) {
      gh.light.calls.length = 0;
      await monitor.poll();
      expect(fetched()).toHaveLength(expected);
      for (const id of fetched()) {
        expect(seen.has(id)).toBe(false);
        seen.add(id);
      }
    }
    gh.light.calls.length = 0;
    await monitor.poll();
    expect(gh.light.calls).toEqual([]); // all fresh again: no details call at all
  });

  it('a Refresh click re-fetches PRs active in the last 7 days even when unchanged (merge state can move without updatedAt)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(T0);
    const { repos, gh, monitor, fetched } = setup();
    gh.prs = [pr(1), pr(2, { updatedAt: T0 - 30 * 86_400_000 })];
    await monitor.poll();
    gh.prs[0] = pr(1, { mergeState: 'BEHIND' }); // the base moved: no updatedAt change
    vi.setSystemTime(T0 + 60_000);
    gh.light.calls.length = 0;
    await monitor.poll();
    expect(gh.light.calls).toEqual([]); // a timed poll reuses both rows
    await monitor.poll({ manual: true });
    expect(fetched()).toEqual(['PR_1']); // recent one only
    expect(repos.prs.get('acme/web#1')!.mergeState).toBe('BEHIND');
  });

  it('a failed details lookup keeps the last snapshot (nothing is closed)', async () => {
    const { repos, gh, monitor } = setup();
    gh.prs = [pr(1)];
    await monitor.poll();
    gh.prs = [pr(1, { updatedAt: Date.now() })];
    gh.prSnapshots = async () => {
      throw new GhError('other', 'HTTP 502');
    };
    await monitor.poll();
    expect(monitor.status().lastPollError).toMatch(/502/);
    expect(repos.prs.get('acme/web#1')!.closedAt).toBeNull();
  });
});

describe('GitHub client: light search and batched details', () => {
  it('pages light searches 100 at a time', async () => {
    const firsts: string[] = [];
    const gh = new GhClient(
      async () => '',
      async (args) => {
        firsts.push(args[args.indexOf('-F') + 1]!);
        const second = args.includes('-f') && args.some((a) => a === 'after=C1');
        const node = (n: number) => ({
          id: `N${n}`,
          number: n,
          isDraft: false,
          updatedAt: '2026-10-29T00:00:00Z',
          headRefOid: 'h',
          repository: { nameWithOwner: 'a/b' },
          author: { __typename: 'Bot', login: 'renovate' },
        });
        return JSON.stringify({
          data: { search: { pageInfo: { hasNextPage: !second, endCursor: second ? null : 'C1' }, nodes: second ? [node(2), {}] : [node(1)] } },
        });
      },
    );
    const out = await gh.searchPrStubs('is:pr');
    expect(firsts).toEqual(['first=100', 'first=100']);
    expect(out.map((s) => [s.nodeId, s.isBot])).toEqual([
      ['N1', true],
      ['N2', true],
    ]);
  });

  it('fetches details 20 per call, splits a batch GitHub times out on, and skips missing PRs', async () => {
    const sizes: number[] = [];
    const gh = new GhClient(
      async () => '',
      async (args) => {
        const ids = args.filter((a) => a.startsWith('ids[]=')).map((a) => a.slice(6));
        sizes.push(ids.length);
        if (ids.length === 20 && ids[0] === 'X20') throw new GhError('other', 'PR details: HTTP 502');
        return JSON.stringify({
          data: {
            nodes: ids.map((id) =>
              id === 'X3'
                ? null
                : {
                    id,
                    number: Number(id.slice(1)),
                    title: 't',
                    url: 'u',
                    isDraft: false,
                    createdAt: '2026-10-01T00:00:00Z',
                    updatedAt: '2026-10-02T00:00:00Z',
                    reviewDecision: null,
                    mergeable: 'MERGEABLE',
                    mergeStateStatus: 'CLEAN',
                    additions: 1,
                    deletions: 0,
                    changedFiles: 1,
                    headRefName: 'h',
                    baseRefName: 'main',
                    headRefOid: 's',
                    repository: { nameWithOwner: 'a/b', viewerDefaultMergeMethod: 'SQUASH' },
                    author: { login: 'x' },
                    labels: { nodes: [] },
                    commits: { nodes: [{ commit: { statusCheckRollup: { state: 'SUCCESS' } } }] },
                  },
            ),
          },
        });
      },
    );
    const ids = Array.from({ length: 45 }, (_, i) => `X${i}`);
    const out = await gh.prSnapshots(ids);
    expect(out.size).toBe(44);
    expect(out.get('X1')).toMatchObject({ ciState: 'pass', repo: 'a/b', number: 1 });
    // 20 + 5 fine; the second 20 fails twice (one 5xx retry), then goes as two 10s.
    expect(sizes.sort((a, b) => a - b)).toEqual([5, 10, 10, 20, 20, 20]);
  });

  it('mapLimit keeps at most N in flight and keeps order', async () => {
    let live = 0;
    let peak = 0;
    const out = await mapLimit([1, 2, 3, 4, 5, 6, 7], 3, async (n) => {
      live++;
      peak = Math.max(peak, live);
      await new Promise((r) => setTimeout(r, 5));
      live--;
      return n * 2;
    });
    expect(out).toEqual([2, 4, 6, 8, 10, 12, 14]);
    expect(peak).toBe(3);
  });
});
