import type { PrListItem } from '@shared/types';
import type { prsRequests } from '@shared/ipc/prs';
import type { AreaHandlers, HandlerDeps } from './deps';

export function prsHandlers(d: HandlerDeps) {
  const { repos } = d;

  return {
    'prs:list': () => {
      const unseen = repos.notifications.openCountsBySource('pr_', Date.now());
      return repos.prs.listOpen().map((pr): PrListItem => {
        const reviews = repos.prReviews.forPr(pr.id);
        const latestDone = reviews.find((r) => r.status === 'done') ?? null;
        return {
          ...pr,
          latestReview: reviews[0] ?? null,
          priorReviews: Math.max(0, reviews.length - 1),
          reviewOutdated: !!latestDone && !!pr.headSha && latestDone.headSha !== pr.headSha,
          unseen: unseen.get(pr.id) ?? 0,
        };
      });
    },
    'prs:refresh': async () => {
      await d.github.poll({ manual: true });
      return d.github.status();
    },
    'prs:review': (r) => d.reviewer.start(r.prId, { accountId: r.accountId, providerId: r.providerId, modelId: r.modelId }).review,
    'prs:getReview': (r) => {
      const review = repos.prReviews.get(r.reviewId);
      if (!review) throw new Error('Review not found');
      const pr = repos.prs.get(review.prId);
      if (r.markOpened && review.status === 'done') {
        d.tracker.track('pr_review_opened', {
          refKind: 'pr',
          refId: review.prId,
          accountId: review.accountId,
          modelId: review.modelId,
          meta: { reviewId: review.id },
        });
      }
      return {
        review,
        pr,
        note: review.noteId ? repos.brainNotes.get(review.noteId) : null,
        history: repos.prReviews.forPr(review.prId),
      };
    },
    'prs:reviewDefaults': () => ({
      accountId: repos.settings.get('pr_review_account_id') || null,
      providerId: repos.settings.get('pr_review_provider_id') || null,
      modelId: repos.settings.get('pr_review_model_id') || null,
    }),
    'prs:reviewers': (r) => {
      const pr = repos.prs.get(r.prId);
      if (!pr?.nodeId) throw new Error('This PR is not fully loaded yet; refresh and try again');
      return d.gh.prReviewers(pr.nodeId);
    },
    'prs:seen': (r) => {
      const n = repos.notifications.resolveBySource(r.prId, 'pr_');
      if (n) {
        d.inboxChanged();
        d.changed('prs');
      }
      return n;
    },
  } satisfies AreaHandlers<typeof prsRequests>;
}
