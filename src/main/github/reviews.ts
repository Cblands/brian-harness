import type { GitHubSettings, PrRow, PrReviewInfo, ReviewDraft } from '@shared/types';
import type { Orchestrator, Notifier } from '../chat/orchestrator';
import { messageBodyText } from '../db/repos';
import type { Repos } from '../db/repos/index';
import type { Tracker } from '../metrics/metrics';
import type { JobHandle, Jobs } from '../jobs/jobs';
import { effortArg, logTurnResult, logTurnStart } from './jobLog';
import type { GhClient, GhPrDetails, GhReviewPayload } from './client';
import { readGitHubSettings } from './monitor';
import { diffLineMap, type DiffLineMap } from './diff';
import { startPrJob } from './prJob';
import { buildReviewPayload, type ReviewPostSelection } from './reviewPayload';
import { buildReviewPrompt, parseReviewDraft } from './reviewPrompt';

// The pieces live next to this file (diff utilities, the prompt and draft parsing, the GitHub payload); importers use this file.
export { diffLineMap, fileTier, numberDiff, type DiffLineMap } from './diff';
export { buildReviewPayload, type ReviewPostSelection } from './reviewPayload';
export { buildReviewPrompt, parseReviewDraft } from './reviewPrompt';

export const REVIEW_PERSONA_KEY = 'code-review-engineer';

export interface ReviewChoice {
  accountId: string | null;
  providerId: string | null;
  modelId: string | null;
}

/**
 * Drafts a local review of a teammate's PR, stored as a brain note with a postable draft:
 * one orchestrated turn over the diff (same account policy as chat). Nothing is posted.
 */
export class PrReviewer {
  constructor(
    private readonly deps: {
      repos: Repos;
      gh: GhClient;
      orchestrator: Orchestrator;
      notifier: Notifier;
      tracker: Pick<Tracker, 'track'>;
      jobs: Jobs;
      onChanged(): void;
    },
  ) {}

  /** Starts a review and returns its row immediately; the result arrives via onChanged. */
  start(prId: string, choice: ReviewChoice): { review: PrReviewInfo; done: Promise<PrReviewInfo> } {
    const { repos } = this.deps;
    const pr = repos.prs.get(prId);
    if (!pr) throw new Error('Unknown PR');
    if (pr.isMine) throw new Error('Reviews are for PRs by other people');
    if (repos.prReviews.forPr(prId).some((r) => r.status === 'running')) throw new Error('A review of this PR is already running');
    const persona = repos.personas.byBuiltinKey(REVIEW_PERSONA_KEY);
    const review = repos.prReviews.create({ prId, headSha: pr.headSha, personaId: persona?.id ?? null, truncated: false });
    repos.settings.set('pr_review_account_id', choice.accountId ?? '');
    repos.settings.set('pr_review_provider_id', choice.providerId ?? '');
    repos.settings.set('pr_review_model_id', choice.modelId ?? '');
    const done = startPrJob(this.deps, pr, {
      id: review.id,
      kind: 'pr_review',
      title: 'Review',
      target: { view: 'prReview', reviewId: review.id },
      args: { prId, ...choice },
      accountId: choice.accountId,
      modelId: choice.modelId,
      run: (job) => this.run(pr, review, persona?.id ?? null, choice, job),
      failed: (e) => repos.prReviews.update(review.id, { status: 'error', errorText: e instanceof Error ? e.message : String(e) }),
    });
    return { review, done };
  }

  private async run(pr: PrRow, review: PrReviewInfo, personaId: string | null, choice: ReviewChoice, job: JobHandle): Promise<PrReviewInfo> {
    const { repos, gh } = this.deps;
    await job.ready;
    job.progress('Fetching the diff');
    const [details, diff] = await Promise.all([gh.prDetails(pr.url), gh.prDiff(pr.url)]);
    job.check();
    const settings = readGitHubSettings(repos);
    const lineMap = diffLineMap(diff);
    job.log(`Diff: ${diff.length.toLocaleString('en-US')} characters across ${details.files.length} files, head ${(details.headRefOid ?? '').slice(0, 7)}`);
    return this.runDiff(pr, review, personaId, choice, job, details, diff, lineMap, settings);
  }

  private async runDiff(
    pr: PrRow,
    review: PrReviewInfo,
    personaId: string | null,
    choice: ReviewChoice,
    job: JobHandle,
    details: GhPrDetails,
    diff: string,
    lineMap: DiffLineMap,
    settings: GitHubSettings,
  ): Promise<PrReviewInfo> {
    const { repos, orchestrator } = this.deps;
    const { prompt, truncated, notReviewed } = buildReviewPrompt(pr, details, diff, settings.maxDiffChars);
    if (truncated) job.log(`Over the ${settings.maxDiffChars.toLocaleString('en-US')}-character cap; not sent: ${notReviewed.join(', ')}`, 'warn');

    const conv = repos.conversations.create({ title: `Review: ${pr.repo}#${pr.number}`, personaId });
    repos.conversations.update(conv.id, { archived: true }); // hidden from Chat; reachable from the review
    repos.prReviews.update(review.id, { conversationId: conv.id, truncated });

    const turn = orchestrator.send({
      conversationId: conv.id,
      text: prompt,
      accountId: choice.accountId,
      providerId: choice.providerId,
      modelId: choice.modelId,
      origin: { kind: 'pr_review', prId: pr.id, reviewId: review.id },
      effort: effortArg(settings.reviewEffort),
    });
    job.onCancel(() => orchestrator.abort(turn.turnId));
    logTurnStart(job, repos, choice.accountId, choice.modelId, prompt.length);
    job.progress('Model reviewing the diff');
    const message = await turn.done;
    job.check();
    const text = messageBodyText(message.content).trim();
    logTurnResult(job, repos, message, text.length);
    if (message.status !== 'complete' || !text) {
      return repos.prReviews.update(review.id, {
        status: 'error',
        accountId: message.accountId,
        modelId: message.meta.servedModel ?? message.modelId,
        errorText: message.errorText ?? `Review turn ended: ${message.status}`,
      });
    }
    return this.finish(pr, review, job, text, details, lineMap, truncated, message.accountId, message.meta.servedModel ?? message.modelId);
  }

  /** Common tail: parse the draft, store the note, notify and track. */
  private finish(
    pr: PrRow,
    review: PrReviewInfo,
    job: JobHandle,
    text: string,
    details: GhPrDetails,
    lineMap: DiffLineMap,
    truncated: boolean,
    accountId: string | null,
    modelId: string | null,
  ): PrReviewInfo {
    const { repos } = this.deps;
    const { doc, draft } = parseReviewDraft(
      text,
      lineMap,
      details.files.map((f) => f.path),
    );
    const count = (pred: (c: ReviewDraft['comments'][number]) => boolean) => draft.comments.filter(pred).length;
    job.log(
      draft.parseError
        ? `No postable draft: ${draft.parseError}`
        : `Draft review: ${draft.event.toLowerCase().replace('_', ' ')}, ${count((c) => c.kind !== 'question')} finding(s) and ${count((c) => c.kind === 'question')} question(s) as comments (${count((c) => c.anchor === 'line')} inline, ${count((c) => c.anchor === 'file')} file-level, ${count((c) => c.anchor === 'body')} in the overall comment)`,
      draft.parseError ? 'warn' : 'info',
    );
    const note = repos.brainNotes.create({ kind: 'review', title: `${pr.repo}#${pr.number}: ${pr.title}`, body: doc, sourceRef: pr.url });
    const done = repos.prReviews.update(review.id, { status: 'done', noteId: note.id, accountId, modelId, draft, truncated });
    this.deps.notifier.notify({
      sourceKind: 'pr_review_ready',
      sourceId: review.id,
      dedupeKey: `pr_review_ready:${review.id}`,
      title: `Review ready: ${pr.repo}#${pr.number}`,
      body: pr.title,
      target: { view: 'prReview', reviewId: review.id },
    });
    this.deps.tracker.track('pr_review_drafted', {
      refKind: 'pr',
      refId: pr.id,
      accountId,
      modelId,
      meta: { reviewId: review.id, truncated },
    });
    return done;
  }

  private readonly posting = new Set<string>();

  /** Checks a post request (throws a clear error) and builds the GitHub payload. */
  validatePost(reviewId: string, sel: ReviewPostSelection): { review: PrReviewInfo; pr: PrRow; payload: GhReviewPayload } {
    const { repos } = this.deps;
    const review = repos.prReviews.get(reviewId);
    if (!review || review.status !== 'done' || !review.draft) throw new Error('This review has no draft to post');
    if (review.postedAt) throw new Error('This review was already posted to GitHub');
    const pr = repos.prs.get(review.prId);
    if (!pr || pr.closedAt) throw new Error('The PR is no longer open');
    if (pr.isMine) throw new Error('GitHub does not allow reviewing your own PR');
    const payload = buildReviewPayload(review.draft, sel, review.headSha);
    // An approval may be bare (GitHub allows it); anything else needs something to say.
    if (!payload.body && !payload.comments.length && sel.event !== 'APPROVE')
      throw new Error('Nothing to post: add an overall comment or keep at least one comment');
    if (sel.event === 'REQUEST_CHANGES' && !payload.body) throw new Error('Requesting changes needs an overall comment');
    return { review, pr, payload };
  }

  /**
   * Posts the (edited) draft as one GitHub review from the user's gh login;
   * audit-logged; never repeated.
   */
  async post(reviewId: string, sel: ReviewPostSelection): Promise<{ url: string | null }> {
    const { repos, gh } = this.deps;
    const { pr, payload } = this.validatePost(reviewId, sel);
    if (this.posting.has(reviewId)) throw new Error('Already posting this review');
    this.posting.add(reviewId);
    const action = { prId: pr.id, reviewId, event: sel.event, comments: payload.comments.length, commitId: payload.commit_id ?? null };
    const audit = { actor: 'user' as const, taskKind: 'github.pr_review_post', integration: 'github', action };
    try {
      const { url } = await gh.createReview(pr.repo, pr.number, payload);
      repos.audit.record({ ...audit, result: 'ok', detail: url });
      repos.prReviews.update(reviewId, { postedAt: Date.now(), postedUrl: url ?? pr.url, postedEvent: sel.event });
      this.deps.tracker.track('pr_review_posted', {
        refKind: 'pr',
        refId: pr.id,
        meta: { reviewId, event: sel.event, comments: payload.comments.length },
      });
      this.deps.onChanged();
      return { url: url ?? null };
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      repos.audit.record({ ...audit, result: 'error', detail: msg });
      throw new Error(`GitHub rejected the review: ${msg}`, { cause: e });
    } finally {
      this.posting.delete(reviewId);
    }
  }
}
