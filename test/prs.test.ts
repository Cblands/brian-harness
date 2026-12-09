import { describe, expect, it, vi } from 'vitest';
import { GhClient, GhError, ciStateOf, type GhPrDetails, type GhSearchPr } from '../src/main/github/client';
import { GitHubPrMonitor, MAX_QUERY_CHARS, buildQueries, readGitHubSettings, resolveTeamMembers, subscribedAuthors } from '../src/main/github/monitor';
import { PrReviewer, buildReviewPrompt, numberedFileDiffs } from '../src/main/github/reviews';
import { Jobs } from '../src/main/jobs/jobs';
import { defaultTiers } from '@shared/inboxTiers';
import { FakeBackend } from './helpers/backends';
import { testDb } from './helpers/db';
import { lightSearch } from './helpers/ghLight';
import { testOrchestrator } from './helpers/orchestrator';

const pr = (over: Partial<GhSearchPr> & { repo: string; number: number }): GhSearchPr => ({
  nodeId: `node-${over.repo}-${over.number}`,
  isBot: false,
  mergeable: 'MERGEABLE',
  mergeState: 'CLEAN',
  mergeMethod: 'SQUASH',
  title: `PR ${over.number}`,
  url: `https://github.com/${over.repo}/pull/${over.number}`,
  authorLogin: 'someone',
  isDraft: false,
  createdAt: 1,
  updatedAt: 2,
  reviewDecision: 'REVIEW_REQUIRED',
  ciState: 'pass',
  additions: 10,
  deletions: 2,
  changedFiles: 1,
  headRef: 'feature',
  baseRef: 'main',
  headSha: 'sha1',
  ...over,
});

/** A fake `gh` that answers GraphQL searches by query text. */
class FakeGh extends GhClient {
  loginResult: string | GhError = 'me-login';
  results = new Map<string, GhSearchPr[]>();
  queries: string[] = [];
  details: GhPrDetails = {
    title: 'Add caching',
    body: 'Adds a cache.',
    author: 'teammate1',
    baseRefName: 'main',
    headRefName: 'cache',
    headRefOid: 'sha1',
    files: [{ path: 'src/a.ts', additions: 3, deletions: 1 }],
    commits: [{ messageHeadline: 'Add cache' }],
  };
  diff = 'diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1,3 @@\n-old\n+new\n+more\n+lines\n';
  constructor() {
    super(async () => '');
  }
  override async login() {
    if (this.loginResult instanceof GhError) throw this.loginResult;
    return this.loginResult;
  }
  /** When set, searches wait for it (to interleave local actions with a running poll). */
  gate: Promise<void> | null = null;
  /** Light search and details derived from searchPrs (the poll's two steps). */
  light = lightSearch(this);
  override searchPrStubs(q: string) {
    return this.light.searchPrStubs(q);
  }
  override prSnapshots(ids: string[]) {
    return this.light.prSnapshots(ids);
  }
  override async searchPrs(q: string) {
    this.queries.push(q);
    if (this.gate) await this.gate;
    for (const [needle, rows] of this.results) if (q.includes(needle)) return rows;
    return [];
  }
  override async prDetails() {
    return this.details;
  }
  override async reviewRequestInfo() {
    return new Map();
  }
  override async prActivity() {
    return new Map();
  }
  override async teamMembers(_team: string): Promise<string[]> {
    return [];
  }
  override async unresolvedCounts(ids: string[]) {
    return new Map(ids.map((id) => [id, 0]));
  }
  override async prDiff() {
    return this.diff;
  }
}

function setup() {
  const { db, repos, tracker } = testDb();
  const gh = new FakeGh();
  const setupNotes: string[] = [];
  const monitor = new GitHubPrMonitor({ repos, gh, notifySetup: (d) => setupNotes.push(d), onChanged: () => {} });
  return { db, repos, tracker, gh, monitor, setupNotes };
}

describe('GitHub queries', () => {
  it('resolves @me to the login, scopes by owner, OR-combines authors, and never hardcodes a user', () => {
    const q = buildQueries('alice', { teams: ['acme/web'], owners: ['acme'] }, ['bob', 'alice', 'Carol', 'bob']);
    expect(q.map((x) => x.q)).toEqual([
      'is:pr is:open archived:false author:alice user:acme',
      'is:pr is:open archived:false review-requested:alice user:acme',
      'is:pr is:open archived:false author:bob author:Carol user:acme',
      'is:pr is:open archived:false team-review-requested:acme/web user:acme',
    ]);
  });

  it('splits author lists to stay under the 256-character search limit', () => {
    const authors = Array.from({ length: 40 }, (_, i) => `teammate-number-${String(i).padStart(2, '0')}`);
    const q = buildQueries('me', { teams: [], owners: [] }, authors).filter((x) => x.key === 'teammate');
    expect(q.length).toBeGreaterThan(1);
    expect(q.every((x) => x.q.length <= MAX_QUERY_CHARS)).toBe(true);
    expect(q.flatMap((x) => x.q.match(/author:\S+/g) ?? [])).toHaveLength(40);
  });

  it('maps CI rollups', () => {
    expect([ciStateOf('SUCCESS'), ciStateOf('FAILURE'), ciStateOf('ERROR'), ciStateOf('PENDING'), ciStateOf(null)]).toEqual([
      'pass',
      'fail',
      'fail',
      'pending',
      null,
    ]);
  });

  /** Runs `f` without waiting out the pause the client takes before its one retry of a 5xx. */
  const skippingRetryPause = async <T>(f: () => Promise<T>): Promise<T> => {
    vi.useFakeTimers();
    try {
      const result = f();
      await vi.runAllTimersAsync();
      return await result;
    } finally {
      vi.useRealTimers();
    }
  };

  it('retries a transient 5xx once', async () => {
    let n = 0;
    const client = new GhClient(
      async () => '',
      async () => {
        if (n++ === 0) throw new GhError('other', 'gh: HTTP 502');
        return 'me\n';
      },
    );
    expect(await skippingRetryPause(() => client.login())).toBe('me');
    expect(n).toBe(2);
  });

  it('shrinks the page size when GitHub times out, and retries the same page', async () => {
    const sizes: string[] = [];
    const client = new GhClient(
      async () => '',
      async (args) => {
        const first = args[args.indexOf('-F') + 1]!;
        sizes.push(first);
        if (first !== 'first=10') throw new GhError('other', 'gh: HTTP 502');
        return JSON.stringify({ data: { search: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] } } });
      },
    );
    expect(await skippingRetryPause(() => client.searchPrs('is:pr'))).toEqual([]);
    // 20 → (502, retried once by exec) → 10 ok
    expect(sizes).toEqual(['first=20', 'first=20', 'first=10']);
  });

  it('pages through GraphQL search results', async () => {
    const calls: string[][] = [];
    const node = (n: number) => ({
      number: n,
      title: 't',
      url: 'u',
      isDraft: false,
      createdAt: '2026-09-01T00:00:00Z',
      updatedAt: '2026-09-02T00:00:00Z',
      reviewDecision: 'APPROVED',
      additions: 1,
      deletions: 1,
      changedFiles: 1,
      headRefName: 'h',
      baseRefName: 'b',
      headRefOid: 's',
      repository: { nameWithOwner: 'o/r' },
      author: { login: 'x' },
      commits: { nodes: [{ commit: { statusCheckRollup: { state: 'SUCCESS' } } }] },
    });
    const client = new GhClient(
      async () => '',
      async (args) => {
        calls.push(args);
        const second = args.includes('after=CUR');
        return JSON.stringify({
          data: { search: { pageInfo: { hasNextPage: !second, endCursor: second ? null : 'CUR' }, nodes: second ? [node(2)] : [node(1)] } },
        });
      },
    );
    const out = await client.searchPrs('is:pr');
    expect(out.map((p) => [p.number, p.reviewDecision, p.ciState])).toEqual([
      [1, 'APPROVED', 'pass'],
      [2, 'APPROVED', 'pass'],
    ]);
    expect(calls).toHaveLength(2);
  });
});

describe('GitHubPrMonitor', () => {
  it('a poll that started before a local merge/push does not bring back its stale snapshot', async () => {
    const { repos, gh, monitor } = setup();
    gh.results.set('author:me-login', [
      pr({ repo: 'a/b', number: 1, authorLogin: 'me-login' }),
      pr({ repo: 'a/b', number: 2, authorLogin: 'me-login', mergeState: 'DIRTY', mergeable: 'CONFLICTING' }),
    ]);
    await monitor.poll();
    let open!: () => void;
    gh.gate = new Promise<void>((r) => (open = r));
    const running = monitor.poll(); // its search still sees #1 open and #2 conflicting
    await new Promise((r) => setTimeout(r, 5));
    repos.prs.markClosed('a/b#1', 'merged', Date.now());
    repos.prs.setLocalMergeState('a/b#2', 'UNKNOWN', 'UNKNOWN', Date.now());
    open();
    await running;
    expect(repos.prs.listOpen().map((p) => p.id)).toEqual(['a/b#2']);
    expect(repos.prs.get('a/b#2')).toMatchObject({ mergeState: 'UNKNOWN', closedAt: null });
    // The next poll (started after the change) applies GitHub's data again.
    gh.gate = null;
    gh.results.set('author:me-login', [pr({ repo: 'a/b', number: 2, authorLogin: 'me-login', mergeState: 'CLEAN' })]);
    await new Promise((r) => setTimeout(r, 2));
    await monitor.poll();
    expect(repos.prs.get('a/b#2')).toMatchObject({ mergeState: 'CLEAN' });
    expect(repos.prs.get('a/b#1')!.closedAt).not.toBeNull();
  });

  it('populates mine and team rows with flags, dedupes, and closes PRs that disappear', async () => {
    const { repos, gh, monitor } = setup();
    repos.settings.set('github_teammates', JSON.stringify(['teammate1']));
    repos.settings.set('github_teams', JSON.stringify(['acme/web']));
    gh.results.set('author:me-login', [pr({ repo: 'acme/api', number: 1, authorLogin: 'me-login' })]);
    gh.results.set('review-requested:me-login', [pr({ repo: 'acme/web', number: 7, authorLogin: 'teammate1' })]);
    gh.results.set('author:teammate1', [
      pr({ repo: 'acme/web', number: 7, authorLogin: 'teammate1' }),
      pr({ repo: 'acme/web', number: 8, authorLogin: 'teammate1', isDraft: true }),
    ]);
    gh.results.set('team-review-requested:acme/web', [pr({ repo: 'acme/web', number: 9, authorLogin: 'teammate2', reviewDecision: 'CHANGES_REQUESTED' })]);
    await monitor.poll();
    const rows = repos.prs.listOpen();
    const byId = Object.fromEntries(rows.map((r) => [r.id, r]));
    expect(rows).toHaveLength(4);
    expect(byId['acme/api#1']).toMatchObject({ isMine: true, inTeam: false });
    expect(byId['acme/web#7']).toMatchObject({ isMine: false, inTeam: true, myReviewRequested: true });
    expect(byId['acme/web#8']).toMatchObject({ isDraft: true, myReviewRequested: false });
    expect(byId['acme/web#9']).toMatchObject({ reviewDecision: 'CHANGES_REQUESTED', inTeam: true });
    expect(monitor.status()).toMatchObject({ loggedIn: true, login: 'me-login', lastPollError: null });

    gh.results.set('author:teammate1', [pr({ repo: 'acme/web', number: 7, authorLogin: 'teammate1' })]);
    await monitor.poll();
    expect(
      repos.prs
        .listOpen()
        .map((r) => r.id)
        .sort(),
    ).toEqual(['acme/api#1', 'acme/web#7', 'acme/web#9']);
  });

  it('reports gh logged out / missing through a setup item, without crashing', async () => {
    const { gh, monitor, setupNotes, repos } = setup();
    gh.loginResult = new GhError('auth', 'gh is not logged in (run gh auth login)');
    await monitor.poll();
    expect(monitor.status()).toMatchObject({ loggedIn: false, ghAvailable: true, detail: expect.stringMatching(/not logged in/) });
    gh.loginResult = new GhError('missing', 'gh is not installed (brew install gh)');
    await monitor.poll();
    expect(monitor.status().ghAvailable).toBe(false);
    expect(setupNotes).toHaveLength(2);
    expect(repos.prs.listOpen()).toEqual([]);
  });

  it('keeps the last snapshot when a poll fails part-way', async () => {
    const { repos, gh, monitor } = setup();
    gh.results.set('author:me-login', [pr({ repo: 'a/b', number: 1, authorLogin: 'me-login' })]);
    await monitor.poll();
    gh.searchPrs = async () => {
      throw new GhError('other', 'HTTP 502');
    };
    await monitor.poll();
    expect(repos.prs.listOpen()).toHaveLength(1);
    expect(monitor.status().lastPollError).toBe('HTTP 502');
  });

  it('coalesces concurrent polls and re-polls once when asked mid-poll', async () => {
    const { repos, gh, monitor } = setup();
    let calls = 0;
    const base = gh.searchPrs.bind(gh);
    let joined: Promise<void>[] = [];
    gh.searchPrs = async (q: string) => {
      if (++calls === 1) {
        // A settings change and two more poll requests land while the first poll is running.
        repos.settings.set('github_teammates', JSON.stringify(['late-teammate']));
        gh.results.set('author:late-teammate', [pr({ repo: 'a/b', number: 5, authorLogin: 'late-teammate' })]);
        joined = [monitor.poll(), monitor.poll()];
      }
      return base(q);
    };
    const first = monitor.poll();
    await first;
    expect(joined).toEqual([first, first]);
    expect(repos.prs.listOpen().map((r) => r.id)).toEqual(['a/b#5']);
    expect(calls).toBe(2 + 3); // first poll: mine + requested; one follow-up adds the teammate query
    expect(monitor.status().polling).toBe(false);
  });

  it('subscribes to team members (cached 12 h, refetched on team change, stale on failure) and starred people', async () => {
    const { repos, gh, monitor } = setup();
    let calls = 0;
    const roster: Record<string, string[] | Error> = { 'acme/web': ['me-login', 'dana', 'ci-helper[bot]'], 'acme/api': ['erin'] };
    gh.teamMembers = async (t: string) => {
      calls++;
      const r = roster[t];
      if (r instanceof Error) throw r;
      return r ?? [];
    };
    repos.settings.set('github_teams', JSON.stringify(['acme/web']));
    repos.settings.set('github_starred', JSON.stringify(['frank']));
    gh.results.set('author:dana author:frank', [pr({ repo: 'acme/web', number: 30, authorLogin: 'dana' })]);
    await monitor.poll();
    expect(gh.queries).toContain('is:pr is:open archived:false author:dana author:frank');
    expect(repos.prs.get('acme/web#30')).toMatchObject({ inTeam: true });
    await monitor.poll();
    expect(calls).toBe(1); // cached
    repos.settings.set('github_teams', JSON.stringify(['acme/web', 'acme/api']));
    const m = await resolveTeamMembers(repos, gh, ['acme/web', 'acme/api']);
    expect(m.members).toEqual({ 'acme/web': ['me-login', 'dana'], 'acme/api': ['erin'] });
    roster['acme/api'] = new Error('HTTP 502');
    const stale = await resolveTeamMembers(repos, gh, ['acme/web', 'acme/api'], true);
    expect(stale).toMatchObject({ members: { 'acme/web': ['me-login', 'dana'], 'acme/api': ['erin'] }, error: 'HTTP 502' });
    expect(subscribedAuthors({ teammates: ['x'], starred: ['y'], autoTeammates: false }, m)).toEqual(['x', 'y']);
  });

  it('reads settings with safe defaults, and falls back to them when a stored value cannot be read', () => {
    const { repos } = setup();
    expect(readGitHubSettings(repos)).toEqual({
      teammates: [],
      teams: [],
      owners: [],
      pollMinutes: 3,
      localRepos: {},
      maxDiffChars: 200000,
      inlineDiffChars: 20000,
      followUp: { enabled: true, quietMinutes: 10, dailyCap: 8, reReviewLines: 300 },
      reviewMode: 'agent',
      reviewEffort: 'high',
      reviewRelated: true,
      includeBots: false,
      autoTeammates: true,
      starred: [],
      inboxTiers: defaultTiers(),
      starredAttention: true,
    });
    repos.settings.set('github_teammates', '{not json');
    repos.settings.set('github_teams', '"not a list"');
    repos.settings.set('github_review_effort', 'bogus');
    repos.settings.set('github_max_diff_chars', 'abc');
    expect(readGitHubSettings(repos)).toMatchObject({ teammates: [], teams: [], reviewEffort: 'high', maxDiffChars: 200000 });
  });
});

describe('review prompt', () => {
  const details: GhPrDetails = {
    title: 'Big change',
    body: 'Body',
    author: 'bob',
    baseRefName: 'main',
    headRefName: 'x',
    headRefOid: 's',
    files: [
      { path: 'big.ts', additions: 500, deletions: 0 },
      { path: 'small.ts', additions: 2, deletions: 1 },
      { path: 'mid.ts', additions: 40, deletions: 0 },
    ],
    commits: [{ messageHeadline: 'Do it' }],
  };
  const chunk = (path: string, lines: number) => `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n${'+x\n'.repeat(lines)}`;
  const diff = chunk('big.ts', 500) + chunk('small.ts', 3) + chunk('mid.ts', 40);

  it('includes everything under the cap', () => {
    const r = buildReviewPrompt({ repo: 'o/r', number: 1, title: 't', url: 'u' }, details, diff, 1_000_000);
    expect(r.truncated).toBe(false);
    expect(r.prompt).toContain('- big.ts (+500 −0)');
    expect(r.prompt).toContain('+++ b/mid.ts');
  });

  it('over the inline limit, sends no diff: the files in review order and how to read each one', () => {
    const fetch = { how: 'the `pr_diff` tool with {"id": "o/r#1", "path": "<path>"}', inlineMax: 1000 };
    const r = buildReviewPrompt({ repo: 'o/r', number: 1, title: 't', url: 'u' }, details, diff, 1_000_000, { fetch });
    expect(r).toMatchObject({ truncated: false, notReviewed: [] });
    expect(r.prompt).not.toContain('+++ b/');
    expect(r.prompt).toContain('pr_diff');
    expect(r.prompt).toMatch(/Files in review order:\n- big\.ts \(500 changed lines/);
    expect(r.prompt).toContain('brian-review');
    // Under the limit the diff is still inlined (cheaper than tool calls).
    const small = buildReviewPrompt({ repo: 'o/r', number: 1, title: 't', url: 'u' }, details, chunk('small.ts', 3), 1_000_000, { fetch });
    expect(small.prompt).toContain('+++ b/small.ts');
  });

  it('pr_diff reads one file (or a few) numbered; a large diff without a path lists the files', () => {
    const out = numberedFileDiffs(diff, ['small.ts', './mid.ts', 'nope.ts']);
    expect(out).toContain('+++ b/small.ts');
    expect(out).toContain('+++ b/mid.ts');
    const hunk = 'diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1,1 +1,2 @@\n keep\n+added\n';
    expect(numberedFileDiffs(hunk, ['a.ts'])).toMatch(/^ +2 \+added$/m); // numbered like review prompts
    expect(out.endsWith('(nope.ts is not changed in this diff)')).toBe(true);
    expect(out).not.toContain('big.ts');
  });

  it('truncates by whole files, largest first, and states what was not reviewed', () => {
    const cap = chunk('mid.ts', 40).length + chunk('small.ts', 3).length + 10;
    const r = buildReviewPrompt({ repo: 'o/r', number: 1, title: 't', url: 'u' }, details, diff, cap);
    expect(r.truncated).toBe(true);
    expect(r.notReviewed).toEqual(['big.ts']);
    expect(r.prompt).toMatch(/Files NOT included \(list them under "Not reviewed"\): big\.ts/);
    expect(r.prompt).not.toContain('+++ b/big.ts');
    expect(r.prompt).toContain('- big.ts (+500 −0)'); // still listed with counts
  });
});

describe('PrReviewer', () => {
  const echoReview = () =>
    new FakeBackend('claude-cli', async function* () {
      yield { type: 'text_delta', text: '## Summary\nAdds a cache. Low risk.\n\n## Findings\nNo confirmed issues.\n\n## Verdict\n**approve**' };
      yield { type: 'usage', usage: { input: 5000, output: 300, cacheRead: 0, cacheWrite: 0, reportedCostUsd: 0.02 } };
      yield { type: 'done', servedModel: 'claude-sonnet-5' };
    });

  it('drafts a review via the orchestrator, stores a searchable note, notifies, tracks, and offers re-review on a new head', async () => {
    const { db, repos, tracker, gh, monitor } = setup();
    const backend = echoReview();
    const notes: { title: string; target?: unknown }[] = [];
    const notifier = {
      notify: (n: { title: string; target?: unknown }) => {
        notes.push(n);
        return true;
      },
    };
    const orchestrator = testOrchestrator({ repos, backends: [backend], notifier, tracker });
    const reviewer = new PrReviewer({ repos, gh, orchestrator, notifier, tracker, jobs: new Jobs(repos, () => {}), onChanged: () => {} });
    const acct = repos.accounts.create({ provider: 'anthropic', kind: 'cli', label: 'Work Max', config: { configDir: null } });

    gh.results.set('review-requested:me-login', [pr({ repo: 'acme/web', number: 7, authorLogin: 'teammate1', headSha: 'sha1' })]);
    await monitor.poll();
    expect(() => reviewer.start('acme/web#404', { accountId: null, providerId: null, modelId: null })).toThrow(/Unknown PR/);

    const { review, done } = reviewer.start('acme/web#7', { accountId: acct.id, providerId: 'anthropic', modelId: 'claude-sonnet-5' });
    expect(review.status).toBe('running');
    const finished = await done;
    expect(finished).toMatchObject({ status: 'done', accountId: acct.id, modelId: 'claude-sonnet-5', headSha: 'sha1' });

    // Prompt reached the model with the review persona as the system prompt.
    expect(backend.last!.system).toContain('Deep dive into every issue');
    expect(backend.last!.prompt).toContain('PR #7: Add caching');
    // Stored as a brain note, searchable; the diff prompt is not in chat search.
    const note = repos.brainNotes.get(finished.noteId!)!;
    expect(note).toMatchObject({ kind: 'review', sourceRef: 'https://github.com/acme/web/pull/7' });
    const hits = repos.search.query('cache');
    expect(hits.some((h) => h.kind === 'note' && h.reviewId === finished.id)).toBe(true);
    expect(hits.some((h) => h.kind === 'message')).toBe(false);
    // Hidden conversation, usage on the chosen account, inbox item, metric.
    expect(repos.conversations.get(finished.conversationId!)!.archived).toBe(true);
    expect(repos.usage.spendSince(acct.id, 0)).toBeCloseTo(0.02);
    expect(notes).toEqual([expect.objectContaining({ title: 'Review ready: acme/web#7', target: { view: 'prReview', reviewId: finished.id } })]);
    expect((db.prepare("SELECT COUNT(*) AS n FROM app_events WHERE kind = 'pr_review_drafted'").get() as { n: number }).n).toBe(1);

    // New commit pushed → head changes → re-review offered.
    gh.results.set('review-requested:me-login', [pr({ repo: 'acme/web', number: 7, authorLogin: 'teammate1', headSha: 'sha2' })]);
    await monitor.poll();
    const reviews = repos.prReviews.forPr('acme/web#7');
    expect(repos.prs.get('acme/web#7')!.headSha).toBe('sha2');
    expect(reviews[0]!.headSha).toBe('sha1'); // → PRs view marks reviewOutdated
    const again = await reviewer.start('acme/web#7', { accountId: acct.id, providerId: 'anthropic', modelId: 'claude-sonnet-5' }).done;
    expect(again.headSha).toBe('sha2');
    expect(repos.prReviews.forPr('acme/web#7')).toHaveLength(2);
  });

  it('refuses to review my own PRs and records gh failures as review errors', async () => {
    const { repos, tracker, gh, monitor } = setup();
    const orchestrator = testOrchestrator({ repos, backends: [echoReview()] });
    const reviewer = new PrReviewer({ repos, gh, orchestrator, notifier: { notify: () => {} }, tracker, jobs: new Jobs(repos, () => {}), onChanged: () => {} });
    gh.results.set('author:me-login', [pr({ repo: 'a/b', number: 1, authorLogin: 'me-login' })]);
    gh.results.set('review-requested:me-login', [pr({ repo: 'a/b', number: 2, authorLogin: 'x' })]);
    await monitor.poll();
    expect(() => reviewer.start('a/b#1', { accountId: null, providerId: null, modelId: null })).toThrow(/other people/);
    gh.prDiff = async () => {
      throw new GhError('other', 'diff too large');
    };
    const r = await reviewer.start('a/b#2', { accountId: null, providerId: null, modelId: null }).done;
    expect(r).toMatchObject({ status: 'error', errorText: 'diff too large' });
  });
});
