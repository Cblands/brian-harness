import type { threadsRequests } from '@shared/ipc/threads';
import { similarThread } from '../../github/reviewThreads';
import type { AreaHandlers, HandlerDeps } from './deps';

export function threadsHandlers(d: HandlerDeps) {
  const { repos } = d;

  return {
    'threads:view': (r) => d.reviewThreads.view(r.prId),
    'threads:post': (r) => d.reviewThreads.postReplies(r.items),
    'threads:resolve': (r) => d.reviewThreads.resolve(r.ids),
    'threads:skip': (r) => d.reviewThreads.skip(r.id, r.skipped),
    'threads:setDraft': (r) => d.reviewThreads.setDraft(r.id, r.draft),
    'threads:checkNow': async (r) => {
      await d.reviewThreads.checkNow(r.prId);
      return d.reviewThreads.view(r.prId);
    },
    'threads:approve': (r) => d.reviewThreads.approve(r.prId),
    'threads:duplicates': (r) => {
      const review = repos.prReviews.get(r.reviewId);
      if (!review?.draft || review.postedAt) return {};
      const open = repos.reviewThreads.open(review.prId);
      const out: Record<string, { threadId: string; path: string | null; line: number | null; body: string }> = {};
      for (const c of review.draft.comments) {
        const t = similarThread(c, open);
        if (t) out[c.id] = { threadId: t.id, path: t.path, line: t.line, body: t.body };
      }
      return out;
    },
  } satisfies AreaHandlers<typeof threadsRequests>;
}
