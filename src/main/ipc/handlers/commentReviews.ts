import type { commentReviewsRequests } from '@shared/ipc/commentReviews';
import type { AreaHandlers, HandlerDeps } from './deps';
import type { Helpers } from './helpers';

export function commentReviewsHandlers(d: HandlerDeps, h: Helpers) {
  const { repos } = d;
  const { openProposal } = h;

  return {
    'prs:commentReview': (r) => d.commentReviewer.start(r.prId, { accountId: r.accountId, providerId: r.providerId, modelId: r.modelId }).review,
    'prs:getCommentReview': (r) => {
      const review = repos.commentReviews.get(r.id);
      if (!review) throw new Error('Comment review not found');
      return {
        review,
        pr: repos.prs.get(review.prId),
        note: review.noteId ? repos.brainNotes.get(review.noteId) : null,
        autonomy: repos.autonomy.level('github.comment_actions'),
        proposal: openProposal('comment_review', review.id),
      };
    },
    'prs:performCommentActions': (r) => d.githubWrites.performCommentActions(r.id, r.actions),
  } satisfies AreaHandlers<typeof commentReviewsRequests>;
}
