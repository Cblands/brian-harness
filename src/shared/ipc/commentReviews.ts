import { z } from 'zod';
import type { AutonomyLevel } from '../autonomy';
import type { ActionProposal, BrainNote, PrCommentReview, PrRow } from '../types';
import { id, modelId, providerId } from './common';

export const commentReviewsRequests = {
  'prs:commentReview': z.object({ prId: z.string().min(1).max(300), accountId: id.nullable(), providerId: providerId.nullable(), modelId: modelId.nullable() }),
  'prs:getCommentReview': z.object({ id }),
  /** The actions the user approved (possibly edited); anything not listed is left alone. */
  'prs:performCommentActions': z.object({
    id,
    actions: z
      .array(
        z.object({
          threadId: z.string().min(1).max(200),
          kind: z.enum(['reply', 'reply_and_resolve', 'resolve', 'change_code', 'none']),
          reply: z.string().max(20_000),
        }),
      )
      .max(200),
  }),
} as const;

export interface CommentReviewsResponses {
  'prs:commentReview': PrCommentReview;
  'prs:getCommentReview': { review: PrCommentReview; pr: PrRow | null; note: BrainNote | null; autonomy: AutonomyLevel; proposal: ActionProposal | null };
  'prs:performCommentActions': { review: PrCommentReview; proposal: ActionProposal; executed: boolean };
}
