import { describe, expect, it } from 'vitest';
import type { ReviewThread } from '@shared/types';
import { GhClient, GhError, type GhPrDetails } from '../src/main/github/client';
import { CommentReviewer, buildCommentPrompt, parseCommentReview } from '../src/main/github/commentReviews';
import { Jobs } from '../src/main/jobs/jobs';
import { FakeBackend } from './helpers/backends';
import { prRow, testDb } from './helpers/db';
import { testOrchestrator } from './helpers/orchestrator';
import { makeWrites } from './helpers/writes';

const threads: ReviewThread[] = [
  {
    id: 'PRRT_a',
    path: 'src/pay.go',
    line: 108,
    isOutdated: true,
    diffHunk: '@@ -1 +1 @@\n-a\n+b',
    comments: [{ author: 'bob', body: 'Handle the nil case?', createdAt: 1, url: 'u1' }],
  },
  {
    id: 'PRRT_b',
    path: 'src/pay_test.go',
    line: 303,
    isOutdated: false,
    diffHunk: null,
    comments: [{ author: 'carol', body: 'nit: rename', createdAt: 2, url: 'u2' }],
  },
  { id: 'PRRT_c', path: null, line: null, isOutdated: false, diffHunk: null, comments: [{ author: 'dan', body: 'Why?', createdAt: 3, url: 'u3' }] },
];

const MODEL_OUTPUT = `## Recommended actions
| # | File | Comment | Action | Response |
|---|---|---|---|---|
| T1 | src/pay.go:108 | nil case | reply_and_resolve | Handled in the guard at line 99. |
| T2 | src/pay_test.go:303 | rename | resolve | — |

## Findings
### T1 · src/pay.go:108
Already guarded.

## Notes
None.

\`\`\`brian-actions
[{"thread": "T1", "action": "reply_and_resolve", "reply": "Handled in the guard at line 99.", "rationale": "Guard exists"},
 {"thread": "T2", "action": "resolve", "reply": "", "rationale": "nit"},
 {"thread": "T9", "action": "reply", "reply": "ghost", "rationale": "unknown thread is ignored"}]
\`\`\``;

describe('comment review parsing', () => {
  it('splits the doc from the actions block, maps T-labels, and defaults missing threads to none', () => {
    const r = parseCommentReview(MODEL_OUTPUT, threads);
    expect(r.parseError).toBeNull();
    expect(r.doc.startsWith('## Recommended actions')).toBe(true);
    expect(r.doc).not.toContain('brian-actions');
    expect(r.actions.map((a) => [a.label, a.threadId, a.kind, a.reply])).toEqual([
      ['T1', 'PRRT_a', 'reply_and_resolve', 'Handled in the guard at line 99.'],
      ['T2', 'PRRT_b', 'resolve', ''],
      ['T3', 'PRRT_c', 'none', ''],
    ]);
  });

  it('keeps the doc and reports a clear error when the block is missing or invalid', () => {
    expect(parseCommentReview('## Recommended actions\nnothing', threads)).toMatchObject({ parseError: expect.stringMatching(/did not include/) });
    const bad = parseCommentReview('doc\n```brian-actions\n[{"thread":"T1","action":"explode"}]\n```', threads);
    expect(bad.parseError).toMatch(/Could not read/);
    expect(bad.actions.every((a) => a.kind === 'none')).toBe(true);
  });

  it('never proposes a reply action with an empty reply', () => {
    const r = parseCommentReview('x\n```brian-actions\n[{"thread":"T1","action":"reply","reply":"  "}]\n```', threads);
    expect(r.actions[0]!.kind).toBe('none');
  });

  it('labels threads and includes their comments, location and hunk in the prompt', () => {
    const d: GhPrDetails = { title: 'Pay', body: 'Body', author: 'me', baseRefName: 'main', headRefName: 'pay', headRefOid: 's', files: [], commits: [] };
    const p = buildCommentPrompt({ repo: 'o/r', number: 5, title: 'Pay', url: 'u' }, d, threads, 'diff --git a/x b/x\n+1', 60000);
    expect(p).toContain('### T1 · src/pay.go:108 (outdated: the code has changed since this comment)');
    expect(p).toContain('**bob**: Handle the nil case?');
    expect(p).toContain('### T3 · (general)');
  });
});

const echo = () =>
  new FakeBackend('claude-cli', async function* () {
    yield { type: 'text_delta', text: MODEL_OUTPUT };
    yield { type: 'usage', usage: { input: 900, output: 200, cacheRead: 0, cacheWrite: 0, reportedCostUsd: 0.01 } };
    yield { type: 'done', servedModel: 'claude-sonnet-5' };
  });

class GhFake extends GhClient {
  posted: { threadId: string; body: string }[] = [];
  resolved: string[] = [];
  failReplyFor = new Set<string>();
  constructor() {
    super(async () => '');
  }
  override async unresolvedThreads() {
    return threads;
  }
  override async prDetails(): Promise<GhPrDetails> {
    return { title: 'Pay', body: 'b', author: 'me', baseRefName: 'main', headRefName: 'pay', headRefOid: 's1', files: [], commits: [] };
  }
  override async prDiff() {
    return 'diff --git a/src/pay.go b/src/pay.go\n+x\n';
  }
  override async replyToThread(threadId: string, body: string) {
    if (this.failReplyFor.has(threadId)) throw new GhError('other', 'Resource not accessible');
    this.posted.push({ threadId, body });
    return `https://github.com/o/r/pull/5#discussion_${threadId}`;
  }
  override async resolveThread(threadId: string) {
    this.resolved.push(threadId);
  }
}

function setup() {
  const { db, repos, tracker } = testDb();
  const gh = new GhFake();
  const backend = echo();
  const notes: string[] = [];
  const notifier = {
    notify: (n: { title: string }) => {
      notes.push(n.title);
      return true;
    },
  };
  const orchestrator = testOrchestrator({ repos, backends: [backend], notifier, tracker });
  const reviewer = new CommentReviewer({ repos, gh, orchestrator, notifier, tracker, jobs: new Jobs(repos, () => {}), onChanged: () => {} });
  const acct = repos.accounts.create({ provider: 'anthropic', kind: 'cli', label: 'Work', config: { configDir: null } });
  const base = { repo: 'o/r', title: 'Pay', url: 'https://github.com/o/r/pull/5', authorLogin: 'me', headRef: 'pay', headSha: 's1', nodeId: 'PR_node' };
  repos.prs.upsert(prRow({ ...base, number: 5, isMine: true }), Date.now());
  repos.prs.setNodeAndMergeable('o/r#5', 'PR_node', 'MERGEABLE');
  repos.prs.upsert(prRow({ ...base, number: 6, isMine: false, authorLogin: 'bob' }), Date.now());
  return { db, repos, gh, backend, reviewer, acct, notes };
}

describe('CommentReviewer', () => {
  it('drafts a comment review doc with actions via the orchestrator', async () => {
    const { repos, backend, reviewer, acct, notes, db } = setup();
    expect(() => reviewer.start('o/r#6', { accountId: null, providerId: null, modelId: null })).toThrow(/your own PRs/);
    const r = await reviewer.start('o/r#5', { accountId: acct.id, providerId: 'anthropic', modelId: 'claude-sonnet-5' }).done;
    expect(r).toMatchObject({ status: 'done', accountId: acct.id, modelId: 'claude-sonnet-5', errorText: null });
    expect(backend.last!.system).toContain('unresolved review comments');
    expect(repos.brainNotes.get(r.noteId!)!).toMatchObject({ kind: 'comment_review' });
    expect(repos.brainNotes.get(r.noteId!)!.body.startsWith('## Recommended actions')).toBe(true);
    expect(r.actions.map((a) => a.kind)).toEqual(['reply_and_resolve', 'resolve', 'none']);
    expect(notes).toEqual(['Comment review ready: o/r#5']);
    expect(repos.prs.threadCounts().get('o/r#5')?.unresolved).toBe(3);
    expect(repos.usage.spendSince(acct.id, 0)).toBeCloseTo(0.01);
    expect((db.prepare("SELECT COUNT(*) AS n FROM app_events WHERE kind = 'pr_comment_review_drafted'").get() as { n: number }).n).toBe(1);
  });

  it('performs only approved actions, only in write mode, audit-logs each, and never repeats done ones', async () => {
    const { repos, gh, reviewer, acct, db } = setup();
    const r = await reviewer.start('o/r#5', { accountId: acct.id, providerId: 'anthropic', modelId: null }).done;
    const approve = [
      {
        threadId: 'PRRT_a',
        kind: 'reply_and_resolve' as const,
        reply: 'Handled by the guard at line 99 (edited).\n\nSee also https://example.com/second-paragraph',
      },
      { threadId: 'PRRT_b', kind: 'resolve' as const, reply: '' },
    ];
    const { writes } = makeWrites(repos, { commentReviewer: reviewer });
    await expect(writes.performCommentActions(r.id, approve)).rejects.toThrow(/set to Observe/);
    expect(gh.posted).toEqual([]);

    repos.autonomy.set('github.comment_actions', 'act_with_approval');
    gh.failReplyFor.add('PRRT_c');
    const { review: out, proposal } = await writes.performCommentActions(r.id, [...approve, { threadId: 'PRRT_c', kind: 'reply', reply: 'Because X.' }]);
    expect(proposal.status).toBe('executed');
    expect(gh.posted).toEqual([{ threadId: 'PRRT_a', body: 'Handled by the guard at line 99 (edited).\n\nSee also https://example.com/second-paragraph' }]);
    // What was approved shows every line that was posted, not the first one.
    expect(proposal.previewMd).toContain(
      '- T1 · reply and resolve:\n\n> Handled by the guard at line 99 (edited).\n> \n> See also https://example.com/second-paragraph\n',
    );
    expect(proposal.previewMd).toContain('- T2 · resolve\n');
    expect(proposal.previewMd).toContain('- T3 · reply: Because X.');
    expect(gh.resolved).toEqual(['PRRT_a', 'PRRT_b']);
    expect(out.actions.map((a) => [a.label, a.status])).toEqual([
      ['T1', 'done'],
      ['T2', 'done'],
      ['T3', 'failed'],
    ]);
    expect(out.actions[2]!.result).toBe('Resource not accessible');
    const audit = repos.audit.recent();
    expect(audit.map((a) => a.result).sort()).toEqual(['error', 'ok', 'ok']);
    expect(audit.every((a) => a.integration === 'github' && a.actor === 'user' && a.proposalId === proposal.id)).toBe(true);

    // Clicking Perform again only retries what isn't done.
    gh.failReplyFor.clear();
    const { review: again } = await writes.performCommentActions(r.id, [...approve, { threadId: 'PRRT_c', kind: 'reply', reply: 'Because X.' }]);
    await expect(writes.performCommentActions(r.id, approve)).rejects.toThrow(/Nothing to perform/);
    expect(gh.posted.map((p) => p.threadId)).toEqual(['PRRT_a', 'PRRT_c']);
    expect(gh.resolved).toEqual(['PRRT_a', 'PRRT_b']);
    expect(again.actions.every((a) => a.status === 'done')).toBe(true);
    expect((db.prepare("SELECT COUNT(*) AS n FROM app_events WHERE kind = 'review_comment_addressed'").get() as { n: number }).n).toBe(3);
  });

  it('change_code posts its reply but never resolves; none/empty are skipped', async () => {
    const { repos, gh, reviewer, acct } = setup();
    repos.autonomy.set('github.comment_actions', 'act_with_approval');
    const r = await reviewer.start('o/r#5', { accountId: acct.id, providerId: 'anthropic', modelId: null }).done;
    const { writes } = makeWrites(repos, { commentReviewer: reviewer });
    const { review: out } = await writes.performCommentActions(r.id, [
      { threadId: 'PRRT_a', kind: 'change_code', reply: 'Good catch, fixing.' },
      { threadId: 'PRRT_b', kind: 'reply', reply: '' },
      { threadId: 'PRRT_c', kind: 'none', reply: 'ignored' },
    ]);
    expect(gh.posted).toEqual([{ threadId: 'PRRT_a', body: 'Good catch, fixing.' }]);
    expect(gh.resolved).toEqual([]);
    expect(out.actions.map((a) => a.status)).toEqual(['done', 'skipped', 'proposed']);
  });

  it('the PR Comment Resolver persona is built in and not deletable', () => {
    const { repos } = setup();
    const p = repos.personas.byBuiltinKey('pr-comment-resolver')!;
    expect(p.systemPrompt).toContain('brian-actions');
    expect(() => repos.personas.delete(p.id)).toThrow(/built in/);
  });
});
