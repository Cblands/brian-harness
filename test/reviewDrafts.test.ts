import { describe, expect, it } from 'vitest';
import { GhClient, type GhPrDetails } from '../src/main/github/client';
import { PrReviewer, buildReviewPayload, buildReviewPrompt, diffLineMap, numberDiff, parseReviewDraft } from '../src/main/github/reviews';
import { Jobs } from '../src/main/jobs/jobs';
import { FakeBackend } from './helpers/backends';
import { prRow, testDb } from './helpers/db';
import { testOrchestrator } from './helpers/orchestrator';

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

function setup() {
  const { db, repos, tracker } = testDb();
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
  return { db, repos, calls, reviewer, acct, setFail: (m: string | null) => (fail = m) };
}

describe('PrReviewer posting', () => {
  it('stores the draft with the review and posts the edited selection once, in write mode, with audit', async () => {
    const { db, repos, calls, reviewer, acct, setFail } = setup();
    const r = await reviewer.start('o/r#5', { accountId: acct.id, providerId: 'anthropic', modelId: 'claude-sonnet-5' }).done;
    expect(r.status).toBe('done');
    expect(r.draft?.comments).toHaveLength(5);
    expect(repos.brainNotes.get(r.noteId!)!.body).not.toContain('brian-review');

    const sel = { event: 'REQUEST_CHANGES' as const, body: 'One question.', comments: [{ id: 'C1', body: 'Was the new argument intended?' }] };
    await expect(reviewer.post(r.id, { ...sel, body: '' })).rejects.toThrow(/needs an overall comment/);

    setFail('HTTP 422: Line could not be resolved');
    await expect(reviewer.post(r.id, sel)).rejects.toThrow(/GitHub rejected the review: HTTP 422/);
    expect(repos.prReviews.get(r.id)!.postedAt).toBeNull();
    setFail(null);

    await reviewer.post(r.id, sel);
    expect(repos.prReviews.get(r.id)).toMatchObject({ postedEvent: 'REQUEST_CHANGES', postedUrl: 'https://github.com/o/r/pull/5#pullrequestreview-1' });
    const post = calls.filter((c) => c.args.includes('POST'));
    expect(post.at(-1)!.args).toEqual(['api', '-X', 'POST', 'repos/o/r/pulls/5/reviews', '--input', '-']);
    expect(JSON.parse(post.at(-1)!.input!)).toEqual({
      commit_id: 'sha1',
      event: 'REQUEST_CHANGES',
      body: 'One question.',
      comments: [{ path: 'src/pay.ts', line: 12, side: 'RIGHT', body: 'Was the new argument intended?' }],
    });
    await expect(reviewer.post(r.id, sel)).rejects.toThrow(/already posted/);
    const audit = db.prepare("SELECT result FROM audit_log WHERE task_kind = 'github.pr_review_post' ORDER BY rowid").all() as {
      result: string;
    }[];
    expect(audit.map((a) => a.result)).toEqual(['error', 'ok']);
    expect((db.prepare("SELECT COUNT(*) AS n FROM app_events WHERE kind = 'pr_review_posted'").get() as { n: number }).n).toBe(1);
  });
});
