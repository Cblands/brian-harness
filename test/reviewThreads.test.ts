import { describe, expect, it } from 'vitest';
import type { ReviewThread } from '@shared/types';
import type { ReviewFollowUpSettings } from '@shared/reviewThreads';
import type { Repos } from '../src/main/db/repos/index';
import { Jobs } from '../src/main/jobs/jobs';
import { Proposals } from '../src/main/autonomy/proposals';
import { registerGitHubExecutors } from '../src/main/github/actions';
import { ReviewThreads, buildThreadCheckPrompt, parseThreadCheck, similarThread } from '../src/main/github/reviewThreads';
import { openThreadsSection, postedComments } from '../src/main/github/reviews';
import { prRow, testDb } from './helpers/db';
import { yes } from './helpers/confirm';

/** Head commits of the test PR, in the order they are pushed. */
const [H1, H2, H3, H4] = ['1', '2', '3', '4'].map((d) => d.repeat(40)) as [string, string, string, string];

const ME = 'me';
const MIN = 60_000;

type GhThread = ReviewThread & { isResolved: boolean };

/** A stub GitHub: threads and head per PR node, compare results, and every write. */
function stubGh() {
  const st = {
    head: H1,
    state: 'OPEN',
    threads: [] as GhThread[],
    changed: [] as { path: string; changes: number }[],
    writes: [] as { kind: string; [k: string]: unknown }[],
  };
  const gh = {
    login: async () => ME,
    prThreads: async () => ({ head: st.head, state: st.state, threads: structuredClone(st.threads) }),
    compareFiles: async () => st.changed,
    replyToThread: async (threadId: string, body: string) => {
      st.writes.push({ kind: 'reply', threadId, body });
      st.threads.find((t) => t.id === threadId)!.comments.push({ author: ME, body, createdAt: Date.now(), url: null });
      return `url-${threadId}`;
    },
    resolveThread: async (threadId: string) => {
      st.writes.push({ kind: 'resolve', threadId });
      st.threads.find((t) => t.id === threadId)!.isResolved = true;
    },
    createReview: async (repo: string, number: number, payload: unknown) => {
      st.writes.push({ kind: 'review', repo, number, payload });
      return { url: 'review-url' };
    },
  };
  /** GitHub's thread for a posted comment (as the review created it). */
  const postThread = (id: string, path: string, line: number | null, body: string) =>
    st.threads.push({
      id,
      path,
      line,
      isOutdated: false,
      diffHunk: null,
      isResolved: false,
      comments: [{ author: ME, body, createdAt: Date.now(), url: `u-${id}` }],
    });
  const reply = (id: string, author: string, body: string) =>
    st.threads.find((t) => t.id === id)!.comments.push({ author, body, createdAt: Date.now(), url: null });
  return { st, gh, postThread, reply };
}

function setup(settings: Partial<ReviewFollowUpSettings> = {}) {
  const { repos, tracker } = testDb();
  // Everything ships at Observe; these tests run follow-up with its kinds raised.
  repos.autonomy.set('github.thread_resolve', 'act_and_report');
  repos.autonomy.set('github.thread_reply', 'act_with_approval');
  repos.autonomy.set('github.pr_approve', 'act_with_approval');
  const jobs = new Jobs(repos, () => {});
  const proposals = new Proposals({ confirm: yes, repos, jobs, tracker, onChanged: () => {} });
  let now = 1_800_000_000_000;
  const { st, gh, postThread, reply } = stubGh();
  const pr = prRow({
    repo: 'acme/web',
    number: 7,
    title: 'Retries',
    authorLogin: 'erin',
    isMine: false,
    inTeam: true,
    reviewDecision: 'REVIEW_REQUIRED',
    myReviewRequested: true,
    ciState: 'pass',
    headRef: 'feat',
    headSha: H1,
  });
  repos.prs.upsert(pr, now);
  repos.prs.setNodeAndMergeable(pr.id, 'PR_7', 'MERGEABLE'); // as the GitHub poll records it
  const review = repos.prReviews.create({ prId: pr.id, headSha: H1, personaId: null, truncated: false });
  repos.prReviews.update(review.id, {
    status: 'done',
    draft: {
      event: 'COMMENT',
      body: 'Overall.',
      parseError: null,
      comments: [
        {
          id: 'C1',
          path: 'src/retry.ts',
          line: 42,
          side: 'RIGHT',
          severity: 'should fix',
          kind: 'finding',
          body: 'This retries forever on 4xx responses.',
          anchor: 'line',
        },
        { id: 'C2', path: 'src/form.tsx', line: 118, side: 'RIGHT', severity: 'nit', kind: 'finding', body: 'Why debounce 300ms here?', anchor: 'line' },
        { id: 'C3', path: 'README.md', line: null, side: 'RIGHT', severity: 'nit', kind: 'finding', body: 'Keep the old name.', anchor: 'file' },
      ],
    },
  });
  const checks: { prompt: string; base: string | null }[] = [];
  let answer = '```brian-threads\n[]\n```';
  const s: ReviewFollowUpSettings = { enabled: true, quietMinutes: 10, dailyCap: 3, reReviewLines: 300, ...settings };
  const threads = new ReviewThreads({
    repos,
    gh,
    proposals,
    jobs,
    settings: () => s,
    check: async (o) => {
      checks.push({ prompt: o.prompt, base: o.base });
      return answer;
    },
    onChanged: () => {},
    now: () => now,
  });
  registerGitHubExecutors(proposals, { repos, threads } as never);
  const post = () => {
    const r = repos.prReviews.get(review.id)!;
    threads.track(
      review.id,
      postedComments(r.draft!, { event: 'COMMENT', body: 'Overall.', comments: r.draft!.comments.map((c) => ({ id: c.id, body: c.body })) }),
    );
    postThread('T-a', 'src/retry.ts', 42, 'This retries forever on 4xx responses.');
    postThread('T-b', 'src/form.tsx', 118, 'Why debounce 300ms here?');
    postThread('T-c', 'README.md', null, 'Keep the old name.');
  };
  return {
    repos,
    proposals,
    threads,
    st,
    reply,
    checks,
    post,
    review,
    pr,
    answer: (a: unknown) => (answer = `Checked.\n\n\`\`\`brian-threads\n${JSON.stringify(a)}\n\`\`\``),
    tick: (ms: number) => (now += ms),
    rows: () => repos.reviewThreads.forPr(pr.id),
  };
}

const byPath = (repos: Repos, path: string) => repos.reviewThreads.forPr('acme/web#7').find((t) => t.path === path)!;

describe('review follow-up: tracking', () => {
  it('turns the posted comments into tracked threads and matches them to GitHub’s on the next poll', async () => {
    const { threads, post, rows } = setup();
    post();
    expect(rows().map((t) => [t.path, t.state, t.threadId])).toEqual([
      ['src/retry.ts', 'waiting', null],
      ['src/form.tsx', 'waiting', null],
      ['README.md', 'waiting', null],
    ]);
    await threads.pollPr('acme/web#7');
    expect(rows().map((t) => t.threadId)).toEqual(['T-a', 'T-b', 'T-c']);
  });
});

describe('review follow-up: pacing', () => {
  it('waits for the pushing to stop, runs one check for a burst of commits, and skips unchanged files without a model', async () => {
    const t = setup();
    t.post();
    await t.threads.pollPr('acme/web#7');
    // Three pushes over 12 minutes, polled each time: nothing runs while they keep coming.
    for (const head of [H2, H3, H4]) {
      t.st.head = head;
      t.tick(4 * MIN);
      await t.threads.pollPr('acme/web#7');
    }
    expect(t.checks).toHaveLength(0);
    expect(t.threads.view('acme/web#7').checkAfter).not.toBeNull();
    // Quiet for 10 minutes: one check, only for the thread whose file changed (no replies elsewhere).
    t.st.changed = [
      { path: 'src/retry.ts', changes: 4 },
      { path: 'src/other.ts', changes: 20 },
    ];
    t.answer([{ thread: 'T1', verdict: 'fixed', note: 'Stops on 4xx now (retry.ts:42)', reply: null }]);
    t.tick(10 * MIN);
    await t.threads.pollPr('acme/web#7');
    expect(t.checks).toHaveLength(1);
    expect(t.checks[0]!.prompt).toContain('### T1 · src/retry.ts:42 · file changed since the last check');
    expect(t.checks[0]!.prompt).not.toContain('src/form.tsx');
    expect(t.checks[0]!.base).toBe(H1); // repo_diff compares with the last checked head
    expect(t.repos.reviewWatches.get('acme/web#7')).toMatchObject({ checkedHead: H4, checksToday: 1, outsideChanges: 20 });
    // A push touching no thread's file: checked off without a model call.
    t.st.head = 'h5';
    t.st.changed = [{ path: 'src/other.ts', changes: 3 }];
    t.tick(MIN);
    await t.threads.pollPr('acme/web#7');
    t.tick(11 * MIN);
    await t.threads.pollPr('acme/web#7');
    expect(t.checks).toHaveLength(1);
    expect(t.repos.reviewWatches.get('acme/web#7')?.checkedHead).toBe('h5');
  });

  it('respects the daily cap (Check now still works)', async () => {
    const t = setup({ dailyCap: 1, quietMinutes: 0 });
    t.post();
    await t.threads.pollPr('acme/web#7');
    t.reply('T-b', 'erin', 'It matches the search box.');
    t.answer([{ thread: 'T1', verdict: 'question', note: 'Asked why 300ms', reply: 'To match the search box.' }]);
    await t.threads.pollPr('acme/web#7');
    t.reply('T-c', 'erin', 'I disagree.');
    await t.threads.pollPr('acme/web#7');
    expect(t.checks).toHaveLength(1);
    await t.threads.checkNow('acme/web#7');
    expect(t.checks).toHaveLength(2);
  });
});

describe('review follow-up: verdicts', () => {
  it('resolves verified fixes on its own, drafts replies for pushback and questions, and keeps one Inbox row per PR', async () => {
    const t = setup({ quietMinutes: 0 });
    t.post();
    await t.threads.pollPr('acme/web#7');
    t.reply('T-a', 'erin', 'Fixed in the latest push.');
    t.reply('T-b', 'erin', 'Why not 500ms?');
    t.reply('T-c', 'erin', 'I’d rather keep the new name; it matches the API.');
    t.st.head = H2;
    t.st.changed = [{ path: 'src/retry.ts', changes: 4 }];
    t.answer([
      { thread: 'T1', verdict: 'fixed', note: 'Stops on 4xx now', reply: null },
      { thread: 'T2', verdict: 'question', note: 'Asked about 500ms', reply: '300ms matches the search box; 500 felt laggy.' },
      { thread: 'T3', verdict: 'pushback', note: 'The API uses the new name', reply: 'Fair, the API uses it. Keep it.' },
    ]);
    await t.threads.pollPr('acme/web#7');
    const a = byPath(t.repos, 'src/retry.ts');
    expect(a).toMatchObject({ state: 'resolved', resolvedBy: 'brian', verdict: 'fixed', isResolved: true });
    expect(t.st.writes).toContainEqual({ kind: 'resolve', threadId: 'T-a' });
    expect(byPath(t.repos, 'src/form.tsx')).toMatchObject({ state: 'needs_you', verdict: 'question', draft: '300ms matches the search box; 500 felt laggy.' });
    expect(byPath(t.repos, 'README.md')).toMatchObject({ state: 'needs_you', verdict: 'pushback' });
    const inbox = t.repos.notifications.findOpen('review_threads', 'acme/web#7');
    expect(inbox?.title).toMatch(/acme\/web#7 · 2 threads need you \(erin\) · 2 drafts ready/);
    // Posting the drafts: replies as me, the threads wait on the author, the Inbox row goes away.
    const r = await t.threads.postReplies([
      { id: byPath(t.repos, 'src/form.tsx').id, body: '300ms matches the search box; 500 felt laggy.' },
      { id: byPath(t.repos, 'README.md').id, body: 'Fair, the API uses it. Keep it.' },
    ]);
    expect(r.executed).toBe(true);
    expect(t.st.writes.filter((w) => w.kind === 'reply')).toHaveLength(2);
    expect(byPath(t.repos, 'src/form.tsx')).toMatchObject({ state: 'waiting', draft: null });
    expect(t.repos.notifications.findOpen('review_threads', 'acme/web#7')).toBeNull();
    // A reply of mine doesn't count as news: no check.
    const before = t.checks.length;
    await t.threads.pollPr('acme/web#7');
    expect(t.checks).toHaveLength(before);
  });

  it('flags a thread the author resolved when the problem is still there', async () => {
    const t = setup({ quietMinutes: 0 });
    t.post();
    await t.threads.pollPr('acme/web#7');
    t.st.threads.find((x) => x.id === 'T-a')!.isResolved = true;
    t.answer([{ thread: 'T1', verdict: 'not_fixed', note: 'retry.ts:42 still retries 4xx', reply: 'This still retries on 4xx (retry.ts:42).' }]);
    await t.threads.pollPr('acme/web#7');
    expect(byPath(t.repos, 'src/retry.ts')).toMatchObject({
      state: 'needs_you',
      verdict: 'not_fixed',
      note: 'Resolved by the author, but retry.ts:42 still retries 4xx',
    });
  });

  it('below Act and report a verified fix asks for one click instead of resolving; settled threads lead to Approve', async () => {
    const t = setup({ quietMinutes: 0 });
    t.repos.autonomy.set('github.thread_resolve', 'act_with_approval');
    t.post();
    await t.threads.pollPr('acme/web#7');
    t.st.head = H2;
    t.st.changed = [
      { path: 'src/retry.ts', changes: 2 },
      { path: 'src/form.tsx', changes: 2 },
      { path: 'README.md', changes: 1 },
    ];
    t.answer([
      { thread: 'T1', verdict: 'fixed', note: 'ok', reply: null },
      { thread: 'T2', verdict: 'later', note: 'Follow-up ticket', reply: null },
      { thread: 'T3', verdict: 'thanks', note: 'Acknowledged', reply: null },
    ]);
    await t.threads.pollPr('acme/web#7');
    expect(t.st.writes.some((w) => w.kind === 'resolve')).toBe(false);
    expect(byPath(t.repos, 'src/retry.ts')).toMatchObject({ state: 'needs_you', suggestResolve: true });
    expect(byPath(t.repos, 'src/form.tsx')).toMatchObject({ state: 'needs_you', verdict: 'later', suggestResolve: true });
    expect(byPath(t.repos, 'README.md')).toMatchObject({ state: 'waiting', verdict: 'thanks' });
    await t.threads.resolve([byPath(t.repos, 'src/retry.ts').id, byPath(t.repos, 'src/form.tsx').id]);
    t.threads.skip(byPath(t.repos, 'README.md').id, true);
    const v = t.threads.view('acme/web#7');
    expect(v).toMatchObject({ readyToApprove: true, needsYou: 0 });
    expect(t.repos.notifications.findOpen('review_threads', 'acme/web#7')?.title).toMatch(/ready to approve/);
    await t.threads.approve('acme/web#7');
    expect(t.st.writes.at(-1)).toMatchObject({ kind: 'review', payload: { commit_id: H2, event: 'APPROVE', body: '', comments: [] } });
  });

  // GitHub keeps an approval when more commits are pushed, so an approval must be for the commit Brian checked.
  it('approves only the commit it checked: not a PR with unchecked commits, and not one that moved after the proposal', async () => {
    const t = setup({ quietMinutes: 0 });
    t.post();
    await t.threads.pollPr('acme/web#7');
    const approvals = () => t.st.writes.filter((w) => w.kind === 'review');

    // The author pushes after Brian's last poll. Brian still believes the head is the one it checked, so the
    // click goes through; the approval reads the head from GitHub again and is not posted.
    t.st.head = H2;
    await expect(t.threads.approve('acme/web#7')).rejects.toThrow(/has commits after 111111111111.*its head is now 222222222222/);
    expect(approvals()).toHaveLength(0);
    const proposal = t.repos.proposals.list({}).find((p) => p.taskKind === 'github.pr_approve')!;
    expect(proposal).toMatchObject({ status: 'failed', action: { prId: 'acme/web#7', head: H1 } });
    expect(proposal.previewMd).toContain(H1.slice(0, 12));

    // Once Brian has seen the new head and not yet checked it, Approve is refused before anything is proposed.
    t.repos.reviewWatches.update('acme/web#7', { head: H2 });
    await expect(t.threads.approve('acme/web#7')).rejects.toThrow(/has commits after 111111111111/);
    expect(approvals()).toHaveLength(0);
  });

  it('does not approve a PR whose head it cannot read from GitHub again', async () => {
    const t = setup();
    // A PR the poll has not given GitHub's id yet: the stored head is all Brian has, and that is what the proposal was made from.
    t.repos.prs.upsert(
      prRow({ repo: 'acme/web', number: 8, title: 'Backoff', authorLogin: 'erin', isMine: false, headRef: 'backoff', headSha: H1 }),
      Date.now(),
    );
    const ctx = { proposalId: 'p1', actor: 'user' as const, job: {} as never };
    await expect(t.threads.performApprove('acme/web#8', H1, ctx)).rejects.toThrow(/cannot read the head commit of acme\/web#8/);
    expect(t.st.writes.filter((w) => w.kind === 'review')).toHaveLength(0);
  });
});

describe('review follow-up: the next review', () => {
  it('sees the open threads, and a repeated comment is matched to its thread', async () => {
    const t = setup();
    t.post();
    await t.threads.pollPr('acme/web#7');
    const open = t.repos.reviewThreads.open('acme/web#7');
    expect(openThreadsSection(open)).toMatch(
      /Do not repeat these[\s\S]*`src\/retry\.ts:42` \(waiting on the author\): This retries forever on 4xx responses\./,
    );
    expect(similarThread({ path: 'src/retry.ts', line: 44, body: 'Still retries forever on 4xx responses in the fallback.' }, open)?.threadId).toBe('T-a');
    expect(similarThread({ path: 'src/retry.ts', line: 90, body: 'Retries forever on 4xx responses.' }, open)).toBeNull(); // too far away
    expect(similarThread({ path: 'src/retry.ts', line: 42, body: 'The timeout constant is unused.' }, open)).toBeNull(); // a different point
  });

  it('parses the check block and writes a prompt with the threads and replies', () => {
    expect(parseThreadCheck('x\n```brian-threads\n[{"thread":"T1","verdict":"pushback","note":"n","reply":"r"}]\n```')).toEqual({
      results: [{ thread: 'T1', verdict: 'pushback', note: 'n', reply: 'r' }],
      error: null,
    });
    expect(parseThreadCheck('no block').error).toMatch(/did not end with a brian-threads block/);
    expect(parseThreadCheck('```brian-threads\n[{"thread":"T1","verdict":"maybe"}]\n```').error).toMatch(/not valid/);
    const p = buildThreadCheckPrompt({
      pr: { repo: 'acme/web', number: 7, title: 'Retries', url: 'u' },
      head: 'abcdef1234567890',
      since: null,
      me: 'me',
      threads: [
        {
          label: 'T1',
          fileChanged: null,
          replies: [],
          t: {
            path: 'a.ts',
            line: 3,
            body: 'Bug.',
            isResolved: false,
            comments: [
              { author: 'me', body: 'Bug.', createdAt: 0, url: null },
              { author: 'erin', body: 'Nope.', createdAt: 0, url: null },
            ],
          } as never,
        },
      ],
    });
    expect(p).toContain('- erin (1970-01-01T00:00:00Z): Nope.');
    expect(p).toContain('never mentioning Brian or AI');
  });
});
