import type { Exemplars } from '../brain/exemplars';
import { oneLine, untrusted } from '@shared/untrusted';
import { z } from 'zod';
import { fetchDiffSection } from './diff';
import type { CommentAction, CommentActionKind, PrCommentReview, PrRow, ReviewThread } from '@shared/types';
import type { Notifier, Orchestrator } from '../chat/orchestrator';
import { messageBodyText } from '../db/repos';
import type { Repos } from '../db/repos/index';
import type { Tracker } from '../metrics/metrics';
import type { JobHandle, Jobs } from '../jobs/jobs';
import { effortArg, logTurnResult, logTurnStart } from './jobLog';
import type { GhClient, GhPrDetails } from './client';
import { readGitHubSettings } from './monitor';
import type { ExecCtx } from '../autonomy/proposals';
import { startPrJob } from './prJob';
import type { ReviewChoice } from './reviews';

export const COMMENT_RESOLVER_KEY = 'pr-comment-resolver';
const ACTION_KINDS = ['reply', 'reply_and_resolve', 'resolve', 'change_code', 'none'] as const;
const MAX_COMMENT_CHARS = 4000;

/** Prompt: the PR, its unresolved threads (labelled T1…), and the diff (capped by whole files). */
export function buildCommentPrompt(
  pr: Pick<PrRow, 'repo' | 'number' | 'title' | 'url'>,
  d: GhPrDetails,
  threads: ReviewThread[],
  diff: string,
  maxDiffChars: number,
  /** Over `inlineMax`, the diff is not inlined: the model reads files' diffs as `how` says. */
  fetch?: { how: string; inlineMax: number },
): string {
  const threadText = threads
    .map((t, i) => {
      const where = `${oneLine(t.path ?? '(general)', 500)}${t.line ? `:${t.line}` : ''}${t.isOutdated ? ' (outdated: the code has changed since this comment)' : ''}`;
      // What reviewers wrote is what this run is about, and it is still other people's text.
      const comments = untrusted(
        'review comments on this thread',
        t.comments.map((c) => `**${oneLine(c.author ?? 'unknown', 80)}**: ${c.body.slice(0, MAX_COMMENT_CHARS)}`).join('\n\n'),
        { code: true },
      );
      const hunk = t.diffHunk
        ? `\nCode the comment was made on:\n${untrusted('diff hunk', `\`\`\`diff\n${t.diffHunk.slice(-3000)}\n\`\`\``, { code: true })}`
        : '';
      return `### T${i + 1} · ${where}\n${comments}${hunk}`;
    })
    .join('\n\n');
  let body = diff;
  let note = '';
  const fetchMode = !!fetch && diff.length > fetch.inlineMax;
  if (!fetchMode && diff.length > maxDiffChars) {
    body = diff.slice(0, maxDiffChars);
    note = `\n(The current diff is ${diff.length.toLocaleString('en-US')} characters; only the first ${maxDiffChars.toLocaleString('en-US')} are shown.)`;
  }
  return [
    `Recommend an action for each unresolved review thread on my pull request.`,
    '',
    `Repository: ${pr.repo}`,
    `PR #${pr.number}: ${oneLine(d.title || pr.title)}`,
    `Branch: ${oneLine(d.headRefName, 200)} → ${oneLine(d.baseRefName, 200)}`,
    `URL: ${pr.url}`,
    '',
    '## Description',
    untrusted('pull request description', (d.body || '(no description)').slice(0, 6000), { code: true }),
    '',
    `## Unresolved threads (${threads.length})`,
    threadText,
    '',
    ...(fetchMode
      ? ['## Current diff', 'Each thread above shows the code it was made on. ' + fetchDiffSection(diff, fetch!.how)]
      : ['## Current diff' + note, untrusted('diff of the pull request', ['```diff', body.trimEnd(), '```'].join('\n'), { code: true })]),
  ].join('\n');
}

const ActionsBlock = z.array(
  z.object({
    thread: z.string(),
    action: z.enum(ACTION_KINDS),
    reply: z.string().optional().default(''),
    rationale: z.string().optional().default(''),
  }),
);

/**
 * Splits the model output into the Markdown doc (without the machine block) and the
 * validated actions. Threads the model skipped become 'none' so every thread is listed.
 */
export function parseCommentReview(text: string, threads: ReviewThread[]): { doc: string; actions: CommentAction[]; parseError: string | null } {
  const m = /```brian-actions\s*\n([\s\S]*?)```\s*$/m.exec(text) ?? /```brian-actions\s*\n([\s\S]*?)```/m.exec(text);
  const doc = (m ? text.slice(0, m.index) + text.slice(m.index + m[0].length) : text).trim();
  const base = (t: ReviewThread, i: number): CommentAction => ({
    threadId: t.id,
    label: `T${i + 1}`,
    kind: 'none',
    reply: '',
    rationale: 'No recommendation for this thread.',
    status: 'proposed',
    result: null,
    performedAt: null,
  });
  const actions = threads.map(base);
  if (!m) return { doc, actions, parseError: 'The review did not include a brian-actions block' };
  let parsed: z.infer<typeof ActionsBlock>;
  try {
    parsed = ActionsBlock.parse(JSON.parse(m[1]!));
  } catch (e) {
    return { doc, actions, parseError: `Could not read the actions block: ${e instanceof Error ? e.message.slice(0, 200) : String(e)}` };
  }
  for (const a of parsed) {
    const i = Number(/^T(\d+)$/i.exec(a.thread.trim())?.[1]) - 1;
    const target = actions[i];
    if (!target) continue;
    const needsReply = a.action === 'reply' || a.action === 'reply_and_resolve';
    actions[i] = {
      ...target,
      kind: needsReply && !a.reply.trim() ? 'none' : a.action,
      reply: a.reply.trim(),
      rationale: a.rationale.trim() || target.rationale,
    };
  }
  return { doc, actions, parseError: null };
}

export interface ActionSelection {
  threadId: string;
  kind: CommentActionKind;
  reply: string;
}

/**
 * Comment reviews on my PRs: one orchestrated turn with the PR Comment Resolver persona
 * producing a Markdown doc (recommended actions first) plus machine-readable actions, and
 * a user-approved step that performs chosen actions on GitHub (write mode required,
 * every write audit-logged).
 */
export class CommentReviewer {
  constructor(
    private readonly deps: {
      repos: Repos;
      gh: GhClient;
      orchestrator: Orchestrator;
      notifier: Notifier;
      tracker: Pick<Tracker, 'track'>;
      jobs: Jobs;
      onChanged(): void;
      /** Re-checks unresolved counts after actions ran. */
      refreshPr?(prId: string): Promise<void>;
      /** Voice exemplars: replies I edited before posting are kept. */
      exemplars?: Pick<Exemplars, 'capture'>;
    },
  ) {}

  /** A new comment review from a discussion's Update Findings, over the same threads; the original stays. */
  createFromDiscussion(baseId: string, text: string, by: { accountId: string | null; modelId: string | null }): PrCommentReview {
    const { repos } = this.deps;
    const base = repos.commentReviews.get(baseId);
    if (!base) throw new Error('Unknown comment review');
    const pr = repos.prs.get(base.prId);
    if (!pr) throw new Error('The PR is no longer tracked');
    const review = repos.commentReviews.create({ prId: pr.id, headSha: base.headSha });
    repos.commentReviews.update(review.id, { threads: base.threads });
    const { doc, actions, parseError } = parseCommentReview(text, base.threads);
    const note = repos.brainNotes.create({
      kind: 'comment_review',
      title: `Comments on ${pr.repo}#${pr.number}: ${pr.title} (updated)`,
      body: doc,
      sourceRef: pr.url,
    });
    const done = repos.commentReviews.update(review.id, {
      status: 'done',
      noteId: note.id,
      accountId: by.accountId ?? base.accountId,
      modelId: by.modelId ?? base.modelId,
      actions,
      errorText: parseError,
    });
    this.deps.onChanged();
    return done;
  }

  start(prId: string, choice: ReviewChoice): { review: PrCommentReview; done: Promise<PrCommentReview> } {
    const { repos } = this.deps;
    const pr = repos.prs.get(prId);
    if (!pr) throw new Error('Unknown PR');
    if (!pr.isMine) throw new Error('Comment reviews are for your own PRs');
    if (!pr.nodeId) throw new Error('PR not fully loaded yet; refresh and try again');
    if (repos.commentReviews.latestForPr(prId)?.status === 'running') throw new Error('A comment review of this PR is already running');
    const review = repos.commentReviews.create({ prId, headSha: pr.headSha });
    const done = startPrJob(this.deps, pr, {
      id: review.id,
      kind: 'comment_review',
      title: 'Comment review',
      target: { view: 'prCommentReview', id: review.id },
      args: { prId, ...choice },
      accountId: choice.accountId,
      modelId: choice.modelId,
      run: (job) => this.run(pr, review, choice, job),
      failed: (e) => repos.commentReviews.update(review.id, { status: 'error', errorText: e instanceof Error ? e.message : String(e) }),
    });
    return { review, done };
  }

  private async run(pr: PrRow, review: PrCommentReview, choice: ReviewChoice, job: JobHandle): Promise<PrCommentReview> {
    const { repos, gh, orchestrator } = this.deps;
    await job.ready;
    job.progress('Fetching review threads');
    const threads = await gh.unresolvedThreads(pr.nodeId!);
    job.check();
    job.log(`${threads.length} unresolved review thread${threads.length === 1 ? '' : 's'}`);
    repos.prs.setUnresolved(pr.id, threads.length, Date.now());
    if (!threads.length) throw new Error('No unresolved review threads on this PR');
    repos.commentReviews.update(review.id, { threads });
    const [details, diff] = await Promise.all([gh.prDetails(pr.url), gh.prDiff(pr.url)]);
    job.check();
    const gs = readGitHubSettings(repos);
    const fetch = diff.length > gs.inlineDiffChars;
    const prompt = buildCommentPrompt(pr, details, threads, diff, gs.maxDiffChars, {
      how: `the \`pr_diff\` tool with {"id": "${pr.id}", "path": "<path>"} (a list of paths reads several at once)`,
      inlineMax: gs.inlineDiffChars,
    });

    const persona = repos.personas.byBuiltinKey(COMMENT_RESOLVER_KEY);
    const conv = repos.conversations.create({ title: `Comments: ${pr.repo}#${pr.number}`, personaId: persona?.id ?? null });
    repos.conversations.update(conv.id, { archived: true });
    repos.commentReviews.update(review.id, { conversationId: conv.id });
    const turn = orchestrator.send({
      conversationId: conv.id,
      text: prompt,
      accountId: choice.accountId,
      providerId: choice.providerId,
      modelId: choice.modelId,
      origin: { kind: 'pr_review', prId: pr.id, reviewId: review.id },
      effort: effortArg(gs.reviewEffort),
      ...(fetch ? { tools: ['pr_diff'], toolCtx: { source: 'agent' as const, trusted: false } } : {}),
    });
    job.onCancel(() => orchestrator.abort(turn.turnId));
    logTurnStart(job, repos, choice.accountId, choice.modelId, prompt.length);
    job.progress(`Model reviewing ${threads.length} thread${threads.length === 1 ? '' : 's'}`);
    const message = await turn.done;
    job.check();
    const text = messageBodyText(message.content).trim();
    logTurnResult(job, repos, message, text.length);
    const modelId = message.meta.servedModel ?? message.modelId;
    if (message.status !== 'complete' || !text) {
      return repos.commentReviews.update(review.id, {
        status: 'error',
        accountId: message.accountId,
        modelId,
        errorText: message.errorText ?? `Review turn ended: ${message.status}`,
      });
    }
    const { doc, actions, parseError } = parseCommentReview(text, threads);
    const note = repos.brainNotes.create({ kind: 'comment_review', title: `Comments on ${pr.repo}#${pr.number}: ${pr.title}`, body: doc, sourceRef: pr.url });
    const done = repos.commentReviews.update(review.id, {
      status: 'done',
      noteId: note.id,
      accountId: message.accountId,
      modelId,
      actions,
      errorText: parseError,
    });
    // The comment review covers the bot comments that were waiting for one.
    if (repos.notifications.resolveKinds(pr.id, ['pr_bot_comments'])) this.deps.notifier.changed?.();
    this.deps.notifier.notify({
      sourceKind: 'pr_comment_review_ready',
      sourceId: review.id,
      dedupeKey: `pr_comment_review_ready:${review.id}`,
      title: `Comment review ready: ${pr.repo}#${pr.number}`,
      body: `${threads.length} unresolved thread${threads.length === 1 ? '' : 's'} · ${pr.title}`,
      target: { view: 'prCommentReview', id: review.id },
    });
    this.deps.tracker.track('pr_comment_review_drafted', {
      refKind: 'pr',
      refId: pr.id,
      accountId: message.accountId,
      modelId,
      meta: { reviewId: review.id, threads: threads.length },
    });
    return done;
  }

  /** Checks a perform request (throws a clear error). */
  validatePerform(reviewId: string, selections: ActionSelection[]): { review: PrCommentReview; pending: ActionSelection[] } {
    const review = this.deps.repos.commentReviews.get(reviewId);
    if (!review || review.status !== 'done') throw new Error('Comment review not ready');
    const pending = selections.filter((sel) => sel.kind !== 'none' && review.actions.some((a) => a.threadId === sel.threadId && a.status !== 'done'));
    if (!pending.length) throw new Error('Nothing to perform: every selected action is done or set to no action');
    return { review, pending };
  }

  /**
   * Performs the approved actions. Only the github.comment_actions executor calls this.
   * Replies are posted as the gh user; resolve kinds resolve the thread after the reply.
   * change_code posts only its reply (code changes are the author's). Done actions are never
   * repeated. Throws when every attempted action failed.
   */
  async perform(reviewId: string, selections: ActionSelection[], ctx: ExecCtx): Promise<{ ok: number; failed: number }> {
    const { repos, gh } = this.deps;
    const { review } = this.validatePerform(reviewId, selections);
    const actions = review.actions.map((a) => ({ ...a }));
    const job = ctx.job;
    let failed = 0;
    let ok = 0;
    try {
      for (const sel of selections) {
        // A stop leaves the remaining actions pending; nothing half-done is posted.
        if (job.signal.aborted) break;
        const a = actions.find((x) => x.threadId === sel.threadId);
        if (!a || a.status === 'done' || sel.kind === 'none') continue;
        const drafted = a.reply;
        a.kind = sel.kind;
        a.reply = sel.reply.trim();
        const postReply = (a.kind === 'reply' || a.kind === 'reply_and_resolve' || a.kind === 'change_code') && a.reply.length > 0;
        const resolve = a.kind === 'reply_and_resolve' || a.kind === 'resolve';
        if (!postReply && !resolve) {
          a.status = 'skipped';
          a.result = 'Nothing to post';
          continue;
        }
        const action = { prId: review.prId, threadId: a.threadId, kind: a.kind, reply: postReply ? a.reply : null, resolve };
        const audit = { actor: ctx.actor, taskKind: 'github.comment_actions', integration: 'github', action, proposalId: ctx.proposalId };
        try {
          let url: string | null = null;
          if (postReply) url = await gh.replyToThread(a.threadId, a.reply);
          if (postReply && drafted) {
            const pr = repos.prs.get(review.prId);
            if (pr)
              this.deps.exemplars?.capture({
                repo: pr.repo,
                kind: 'reply',
                title: `${pr.repo}#${pr.number}`,
                sourceRef: url ?? pr.url,
                edits: [{ where: a.label, draft: drafted, posted: a.reply }],
              });
          }
          if (resolve) await gh.resolveThread(a.threadId);
          a.status = 'done';
          a.result = url ?? (resolve ? 'Resolved' : 'Posted');
          a.performedAt = Date.now();
          repos.audit.record({ ...audit, result: 'ok', detail: url });
          job.log(`${a.label}: ${postReply ? 'replied' : ''}${postReply && resolve ? ' and ' : ''}${resolve ? 'resolved' : ''}${url ? ` (${url})` : ''}`);
          ok++;
          this.deps.tracker.track('review_comment_addressed', { refKind: 'pr', refId: review.prId, meta: { reviewId, kind: a.kind } });
        } catch (e) {
          a.status = 'failed';
          a.result = e instanceof Error ? e.message : String(e);
          repos.audit.record({ ...audit, result: 'error', detail: a.result });
          job.log(`${a.label}: failed: ${a.result}`, 'error');
          failed++;
        }
        repos.commentReviews.update(reviewId, { actions });
      }
    } finally {
      if (failed && ok) job.log(`${failed} of ${failed + ok} action(s) failed`, 'warn');
      repos.commentReviews.update(reviewId, { actions });
      await this.deps.refreshPr?.(review.prId).catch(() => {});
      this.deps.onChanged();
    }
    if (failed && !ok) throw new Error(`All ${failed} action(s) failed`);
    return { ok, failed };
  }
}
