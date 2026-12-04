import type { commentReviewsRequests } from '@shared/ipc/commentReviews';
import type { AreaHandlers, HandlerDeps } from './deps';

export function commentReviewsHandlers(d: HandlerDeps) {
  const { repos } = d;

  return {
    'prs:commentReview': (r) => d.commentReviewer.start(r.prId, { accountId: r.accountId, providerId: r.providerId, modelId: r.modelId }).review,
    'prs:getCommentReview': (r) => {
      const review = repos.commentReviews.get(r.id);
      if (!review) throw new Error('Comment review not found');
      return {
        review,
        pr: repos.prs.get(review.prId),
        note: review.noteId ? repos.brainNotes.get(review.noteId) : null,
      };
    },
    'prs:performCommentActions': (r) => d.commentReviewer.perform(r.id, r.actions),
  } satisfies AreaHandlers<typeof commentReviewsRequests>;
}
