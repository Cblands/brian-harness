import { describe, expect, it } from 'vitest';
import { GhClient, type GhPrDetails } from '../src/main/github/client';
import { PrReviewer, buildReviewPayload, buildReviewPrompt, diffLineMap, numberDiff, parseReviewDraft } from '../src/main/github/reviews';
import { Jobs } from '../src/main/jobs/jobs';
import { FakeBackend } from './helpers/backends';
import { prRow, testDb } from './helpers/db';
import { testOrchestrator } from './helpers/orchestrator';
import { makeWrites } from './helpers/writes';
import { Proposals } from '../src/main/autonomy/proposals';
import { z } from 'zod';
import { Exemplars } from '../src/main/brain/exemplars';
import { yes } from './helpers/confirm';

const DIFF = [
  'diff --git a/src/pay.ts b/src/pay.ts',
  'index 1..2 100644',
  '--- a/src/pay.ts',
  '+++ b/src/pay.ts',
  '@@ -10,4 +10,5 @@ export function pay(p) {',
  '   const a = 1;',
  '-  charge(p);',
  '+  if (!p) return;',
  '+  charge(p, a);',
  '   log(p);',
  '   return a;',
  'diff --git a/README.md b/README.md',
  '--- a/README.md',
  '+++ b/README.md',
  '@@ -1 +1 @@',
  '-old',
  '+new',
  '',
].join('\n');

const DETAILS: GhPrDetails = {
  title: 'Pay guard',
  body: 'Adds a guard.',
  author: 'bob',
  baseRefName: 'main',
  headRefName: 'guard',
  headRefOid: 'sha1',
  files: [
    { path: 'src/pay.ts', additions: 2, deletions: 1 },
    { path: 'README.md', additions: 1, deletions: 1 },
    { path: 'big/generated.ts', additions: 900, deletions: 0 },
  ],
  commits: [{ messageHeadline: 'Guard' }],
};

const MODEL_OUTPUT = [
  '## Summary',
  'Adds a guard. Risk **low**.',
  '',
  '## Findings',
  '**should fix** `src/pay.ts:12`: the extra argument changes behaviour.',
  '',
  '## Verdict',
  '**request changes**: one behaviour change.',
  '',
  '```brian-review',
  JSON.stringify({
    event: 'request changes',
    body: 'Nice guard; one question about the new argument.',
    comments: [
      { path: 'src/pay.ts', line: 12, side: 'RIGHT', severity: 'should fix', body: '`charge` now gets `a`; was that intended?' },
      { path: 'src/pay.ts', line: 11, side: 'LEFT', severity: 'nit', body: 'Removed call' },
      { path: 'src/pay.ts', line: 99, severity: 'nit', body: 'Outside the diff' },
      { path: 'big/generated.ts', line: 5, body: 'Truncated file' },
      { path: 'src/other.ts', line: 1, body: 'Not in this PR' },
    ],
  }),
  '```',
].join('\n');

describe('review drafts', () => {
  it('maps commentable diff lines and numbers the diff for the prompt', () => {
    const m = diffLineMap(DIFF);
    expect([...m.get('src/pay.ts')!.right].sort((a, b) => a - b)).toEqual([10, 11, 12, 13, 14]);
    expect([...m.get('src/pay.ts')!.left].sort((a, b) => a - b)).toEqual([10, 11, 12, 13]);
    expect([...m.get('README.md')!.right]).toEqual([1]);
    const numbered = numberDiff(DIFF).split('\n');
    expect(numbered).toContain('    10    const a = 1;');
    expect(numbered).toContain('   L11 -  charge(p);');
    expect(numbered).toContain('    12 +  charge(p, a);');
    const { prompt } = buildReviewPrompt({ repo: 'o/r', number: 5, title: 't', url: 'u' }, DETAILS, DIFF, 60_000);
    expect(prompt).toContain('    12 +  charge(p, a);');
    expect(prompt).toContain('```brian-review');
  });

  it('parses the draft, strips it from the doc, and anchors each comment to what GitHub accepts', () => {
    const { doc, draft } = parseReviewDraft(
      MODEL_OUTPUT,
      diffLineMap(DIFF),
      DETAILS.files.map((f) => f.path),
    );
    expect(doc.endsWith('one behaviour change.')).toBe(true);
    expect(doc).not.toContain('brian-review');
    expect(draft.event).toBe('REQUEST_CHANGES');
    expect(draft.parseError).toBeNull();
    expect(draft.comments.map((c) => [c.id, c.anchor])).toEqual([
      ['C1', 'line'],
      ['C2', 'line'],
      ['C3', 'file'],
      ['C4', 'file'],
      ['C5', 'body'],
    ]);
    expect(draft.comments[1]).toMatchObject({ side: 'LEFT', line: 11 });

    const none = parseReviewDraft('## Summary\nx\n\n## Verdict\n**approve**: fine.', new Map(), []);
    expect(none.draft).toMatchObject({ event: 'APPROVE', comments: [], parseError: 'The review did not include a brian-review block' });
    const broken = parseReviewDraft('## Verdict\n**needs discussion**\n```brian-review\n{nope\n```', new Map(), []);
    expect(broken.draft.event).toBe('COMMENT');
    expect(broken.draft.parseError).toMatch(/Could not read the draft review/);
  });

  it('builds the REST payload: inline, file-level and body comments; PENDING omits the event', () => {
    const { draft } = parseReviewDraft(
      MODEL_OUTPUT,
      diffLineMap(DIFF),
      DETAILS.files.map((f) => f.path),
    );
    const sel = {
      event: 'COMMENT' as const,
      body: 'Overall.',
      comments: [
        { id: 'C1', body: 'Edited C1' },
        { id: 'C3', body: 'Outside' },
        { id: 'C5', body: 'Elsewhere' },
        { id: 'C2', body: '   ' }, // emptied → dropped
      ],
    };
    expect(buildReviewPayload(draft, sel, 'sha1')).toEqual({
      commit_id: 'sha1',
      event: 'COMMENT',
      body: 'Overall.\n\n**src/other.ts:1:** Elsewhere',
      comments: [
        { path: 'src/pay.ts', line: 12, side: 'RIGHT', body: 'Edited C1' },
        { path: 'src/pay.ts', subject_type: 'file', body: '**Line 99:** Outside' },
      ],
    });
    expect('event' in buildReviewPayload(draft, { ...sel, event: 'PENDING' }, null)).toBe(false);
  });
});

const reviewing = () =>
  new FakeBackend('claude-cli', async function* () {
    yield { type: 'text_delta', text: MODEL_OUTPUT };
    yield { type: 'usage', usage: { input: 1000, output: 200, cacheRead: 0, cacheWrite: 0, reportedCostUsd: 0.01 } };
    yield { type: 'done', servedModel: 'claude-sonnet-5' };
  });

function setup(opts: { exemplars?: boolean } = {}) {
  const { db, repos, tracker } = testDb();
  const cheapPrompts: string[] = [];
  const exemplars = opts.exemplars
    ? new Exemplars({
        repos,
        tracker,
        cheap: {
          available: () => true,
          complete: async ({ prompt }) => {
            cheapPrompts.push(prompt);
            return { text: 'Shorter; asks instead of asserting.', accountId: 'a', modelId: 'm', costUsd: 0 };
          },
        },
      })
    : undefined;
  const calls: { args: string[]; input?: string }[] = [];
  let fail: string | null = null;
  const gh = new GhClient(
    async () => '',
    async (args, opts) => {
      calls.push({ args, input: opts?.input });
      if (args[0] === 'pr' && args[1] === 'view') return JSON.stringify({ ...DETAILS, author: { login: 'bob' }, files: DETAILS.files });
      if (args[0] === 'pr' && args[1] === 'diff') return DIFF;
      if (args.includes('POST')) {
        if (fail) throw new Error(fail);
        return JSON.stringify({ html_url: 'https://github.com/o/r/pull/5#pullrequestreview-1' });
      }
      throw new Error(`unexpected gh ${args.join(' ')}`);
    },
  );
  const backend = reviewing();
  const orchestrator = testOrchestrator({ repos, backends: [backend], tracker });
  const reviewer = new PrReviewer({
    repos,
    gh,
    orchestrator,
    notifier: { notify: () => {} },
    tracker,
    jobs: new Jobs(repos, () => {}),
    onChanged: () => {},
    exemplars,
  });
  const acct = repos.accounts.create({ provider: 'anthropic', kind: 'cli', label: 'Max', config: { configDir: null } });
  const pr = prRow({
    repo: 'o/r',
    number: 5,
    title: 'Pay guard',
    authorLogin: 'bob',
    isMine: false,
    inTeam: true,
    myReviewRequested: true,
    additions: 3,
    deletions: 2,
    changedFiles: 2,
    headRef: 'guard',
    headSha: 'sha1',
    nodeId: 'PR_n',
  });
  repos.prs.upsert(pr, Date.now());
  return { db, repos, calls, reviewer, acct, backend, cheapPrompts, setFail: (m: string | null) => (fail = m) };
}

describe('voice exemplars', () => {
  it('an edited draft becomes an exemplar; the next review draft on the repo gets it and lists it under Context used', async () => {
    const { db, repos, reviewer, acct, backend, cheapPrompts } = setup({ exemplars: true });
    const r = await reviewer.start('o/r#5', { accountId: acct.id, providerId: 'anthropic', modelId: 'claude-sonnet-5' }).done;
    const drafted = r.draft!.comments.find((c) => c.id === 'C1')!;
    const { writes } = makeWrites(repos, { reviewer });
    repos.autonomy.set('github.pr_review_post', 'act_with_approval');
    await writes.postReview(r.id, { event: 'COMMENT', body: r.draft!.body, comments: [{ id: 'C1', body: 'Intended?' }] });
    const [ex] = repos.brainNotes.listByScope('exemplar', 'repo:o/r');
    expect(ex).toMatchObject({ kind: 'exemplar', title: 'Voice: review on o/r#5' });
    expect(ex!.body).toContain(`**Draft**\n\n${drafted.body}`);
    expect(ex!.body).toContain('**Posted**\n\nIntended?');
    // The unchanged overall comment isn't an edit.
    expect(ex!.body).not.toContain('### overall comment');
    await new Promise((res) => setTimeout(res, 20));
    expect(cheapPrompts).toHaveLength(1);
    expect(repos.brainNotes.get(ex!.id)!.body).toContain('## What changed\nShorter; asks instead of asserting.');

    const r2 = await reviewer.start('o/r#5', { accountId: acct.id, providerId: 'anthropic', modelId: 'claude-sonnet-5' }).done;
    expect(r2.status).toBe('done');
    expect(backend.last!.context).toContain('## How I edit your drafts (examples)');
    expect(backend.last!.context).toContain('Intended?');
    const msg = repos.messages.list(r2.conversationId!).find((m) => m.role === 'assistant')!;
    expect(msg.meta.contextUsed).toEqual([expect.objectContaining({ id: ex!.id, kind: 'exemplar' })]);
    const ev = db.prepare("SELECT ref_kind, meta_json FROM app_events WHERE kind = 'brain_retrieval'").all() as { ref_kind: string; meta_json: string }[];
    expect(ev).toEqual([{ ref_kind: 'pr_review', meta_json: expect.stringContaining(ex!.id) }]);
  });

  it('posting a draft unchanged keeps no exemplar', async () => {
    const { repos, reviewer, acct } = setup({ exemplars: true });
    const r = await reviewer.start('o/r#5', { accountId: acct.id, providerId: 'anthropic', modelId: 'claude-sonnet-5' }).done;
    const c1 = r.draft!.comments.find((c) => c.id === 'C1')!;
    const { writes } = makeWrites(repos, { reviewer });
    repos.autonomy.set('github.pr_review_post', 'act_with_approval');
    await writes.postReview(r.id, { event: 'COMMENT', body: r.draft!.body, comments: [{ id: 'C1', body: `${c1.body}  ` }] });
    expect(repos.brainNotes.listByKind('exemplar')).toHaveLength(0);
  });
});

describe('PrReviewer posting', () => {
  it('stores the draft with the review and posts the edited selection once, in write mode, with audit', async () => {
    const { db, repos, calls, reviewer, acct, setFail } = setup();
    const r = await reviewer.start('o/r#5', { accountId: acct.id, providerId: 'anthropic', modelId: 'claude-sonnet-5' }).done;
    expect(r.status).toBe('done');
    expect(r.draft?.comments).toHaveLength(5);
    expect(repos.brainNotes.get(r.noteId!)!.body).not.toContain('brian-review');

    const sel = { event: 'REQUEST_CHANGES' as const, body: 'One question.', comments: [{ id: 'C1', body: 'Was the new argument intended?' }] };
    const { writes } = makeWrites(repos, { reviewer });
    await expect(writes.postReview(r.id, sel)).rejects.toThrow(/set to Observe/);
    expect(repos.proposals.list()).toHaveLength(0); // observe: not even a proposal
    repos.autonomy.set('github.pr_review_post', 'act_with_approval');
    await expect(writes.postReview(r.id, { ...sel, body: '' })).rejects.toThrow(/needs an overall comment/);

    setFail('HTTP 422: Line could not be resolved');
    await expect(writes.postReview(r.id, sel)).rejects.toThrow(/GitHub rejected the review: HTTP 422/);
    expect(repos.prReviews.get(r.id)!.postedAt).toBeNull();
    expect(repos.proposals.list()[0]).toMatchObject({ status: 'failed', taskKind: 'github.pr_review_post' });
    setFail(null);

    const posted = await writes.postReview(r.id, sel);
    expect(posted.executed).toBe(true);
    expect(posted.proposal.status).toBe('executed');
    expect(posted.review).toMatchObject({ postedEvent: 'REQUEST_CHANGES', postedUrl: 'https://github.com/o/r/pull/5#pullrequestreview-1' });
    const post = calls.filter((c) => c.args.includes('POST'));
    expect(post.at(-1)!.args).toEqual(['api', '-X', 'POST', 'repos/o/r/pulls/5/reviews', '--input', '-']);
    expect(JSON.parse(post.at(-1)!.input!)).toEqual({
      commit_id: 'sha1',
      event: 'REQUEST_CHANGES',
      body: 'One question.',
      comments: [{ path: 'src/pay.ts', line: 12, side: 'RIGHT', body: 'Was the new argument intended?' }],
    });
    await expect(writes.postReview(r.id, sel)).rejects.toThrow(/already posted/);
    const audit = db.prepare("SELECT result, proposal_id FROM audit_log WHERE task_kind = 'github.pr_review_post' ORDER BY rowid").all() as {
      result: string;
      proposal_id: string;
    }[];
    expect(audit.map((a) => a.result)).toEqual(['error', 'ok']);
    expect(audit[1]!.proposal_id).toBe(posted.proposal.id);
    expect((db.prepare("SELECT COUNT(*) AS n FROM app_events WHERE kind = 'pr_review_posted'").get() as { n: number }).n).toBe(1);
  });
});

describe('Posting through the autonomy dial', () => {
  it('propose creates a waiting proposal; approving with raise posts; act_and_report posts with a report item', async () => {
    const { repos, calls, reviewer, acct } = setup();
    const r = await reviewer.start('o/r#5', { accountId: acct.id, providerId: 'anthropic', modelId: 'claude-sonnet-5' }).done;
    const notes: { title: string; tier?: string }[] = [];
    const { writes, proposals } = makeWrites(repos, { reviewer }, { notes });
    const sel = { event: 'COMMENT' as const, body: 'Looks fine.', comments: [] };
    repos.autonomy.set('github.pr_review_post', 'propose');
    const proposed = await writes.postReview(r.id, sel);
    expect(proposed.executed).toBe(false);
    expect(proposed.proposal.status).toBe('proposed');
    expect(proposed.proposal.previewMd).toContain('Looks fine.');
    expect(calls.some((c) => c.args.includes('POST'))).toBe(false);
    await expect(proposals.approve(proposed.proposal.id)).rejects.toThrow(/set to Propose/);
    // A second click replaces the waiting proposal instead of stacking another.
    const again = await writes.postReview(r.id, sel);
    expect(repos.proposals.get(proposed.proposal.id)!.status).toBe('rejected');
    const done = await proposals.approve(again.proposal.id, { raise: true });
    expect(done.proposal.status).toBe('executed');
    expect(repos.autonomy.level('github.pr_review_post')).toBe('act_with_approval');
    expect(calls.filter((c) => c.args.includes('POST'))).toHaveLength(1);
    expect(notes).toEqual([]); // the user approved: no report

    const r2 = await reviewer.start('o/r#5', { accountId: acct.id, providerId: 'anthropic', modelId: 'claude-sonnet-5' }).done;
    repos.autonomy.set('github.pr_review_post', 'act_and_report');
    const now = await writes.postReview(r2.id, sel);
    expect(now.executed).toBe(true);
    expect(notes).toEqual([{ title: 'Done: Post review on o/r#5', tier: 'activity' }]);
  });

  it('an undecided proposal expires after its time to live and can no longer be approved', async () => {
    const { repos, reviewer, acct } = setup();
    const r = await reviewer.start('o/r#5', { accountId: acct.id, providerId: 'anthropic', modelId: 'claude-sonnet-5' }).done;
    let t = Date.now();
    const clocked = new Proposals({ confirm: yes, repos, jobs: new Jobs(repos, () => {}), onChanged: () => {}, now: () => t });
    clocked.register({ taskKind: 'github.pr_review_post', integration: 'github', schema: z.object({ reviewId: z.string() }), run: async () => null });
    repos.autonomy.set('github.pr_review_post', 'propose');
    const p = await clocked.propose({
      taskKind: 'github.pr_review_post',
      action: { reviewId: r.id },
      title: 't',
      preview: 'p',
      source: { kind: 'pr_review', id: r.id },
    });
    expect(repos.proposals.listOpen(t)).toHaveLength(1);
    t += 8 * 86_400_000;
    expect(repos.proposals.listOpen(t)).toHaveLength(0);
    expect(clocked.expire()).toBe(1);
    expect(repos.proposals.get(p.proposal.id)!.status).toBe('expired');
    await expect(clocked.approve(p.proposal.id, { raise: true })).rejects.toThrow(/already expired/);
  });
});
