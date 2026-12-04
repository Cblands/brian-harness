import type { GitHubSettings, PrRow, PrReviewInfo } from '@shared/types';
import type { Orchestrator, Notifier } from '../chat/orchestrator';
import { messageBodyText } from '../db/repos';
import type { Repos } from '../db/repos/index';
import type { Tracker } from '../metrics/metrics';
import { effortArg } from './jobLog';
import type { GhClient, GhPrDetails } from './client';
import { readGitHubSettings } from './monitor';
import { buildReviewPrompt } from './reviewPrompt';

// The pieces live next to this file (diff utilities, the prompt); importers use this file.
export { fileTier } from './diff';
export { buildReviewPrompt } from './reviewPrompt';

export const REVIEW_PERSONA_KEY = 'code-review-engineer';

export interface ReviewChoice {
  accountId: string | null;
  providerId: string | null;
  modelId: string | null;
}

/**
 * Drafts a local review of a teammate's PR, stored as a brain note:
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
    this.deps.onChanged();
    const done = this.run(pr, review, persona?.id ?? null, choice).catch((e) =>
      repos.prReviews.update(review.id, { status: 'error', errorText: e instanceof Error ? e.message : String(e) }),
    );
    void done.then(() => this.deps.onChanged());
    return { review, done };
  }

  private async run(pr: PrRow, review: PrReviewInfo, personaId: string | null, choice: ReviewChoice): Promise<PrReviewInfo> {
    const { repos, gh } = this.deps;
    const [details, diff] = await Promise.all([gh.prDetails(pr.url), gh.prDiff(pr.url)]);
    const settings = readGitHubSettings(repos);
    return this.runDiff(pr, review, personaId, choice, details, diff, settings);
  }

  private async runDiff(
    pr: PrRow,
    review: PrReviewInfo,
    personaId: string | null,
    choice: ReviewChoice,
    details: GhPrDetails,
    diff: string,
    settings: GitHubSettings,
  ): Promise<PrReviewInfo> {
    const { repos, orchestrator } = this.deps;
    const { prompt, truncated } = buildReviewPrompt(pr, details, diff, settings.maxDiffChars);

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
    const message = await turn.done;
    const text = messageBodyText(message.content).trim();
    if (message.status !== 'complete' || !text) {
      return repos.prReviews.update(review.id, {
        status: 'error',
        accountId: message.accountId,
        modelId: message.meta.servedModel ?? message.modelId,
        errorText: message.errorText ?? `Review turn ended: ${message.status}`,
      });
    }
    return this.finish(pr, review, text, truncated, message.accountId, message.meta.servedModel ?? message.modelId);
  }

  /** Common tail: store the note, notify and track. */
  private finish(pr: PrRow, review: PrReviewInfo, text: string, truncated: boolean, accountId: string | null, modelId: string | null): PrReviewInfo {
    const { repos } = this.deps;
    const note = repos.brainNotes.create({ kind: 'review', title: `${pr.repo}#${pr.number}: ${pr.title}`, body: text, sourceRef: pr.url });
    const done = repos.prReviews.update(review.id, { status: 'done', noteId: note.id, accountId, modelId, truncated });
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
}
