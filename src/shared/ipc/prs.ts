import { z } from 'zod';
import type { AutonomyLevel } from '../autonomy';
import type { ActionProposal, BrainNote, GitHubStatus, PrListItem, PrReviewers, PrReviewInfo, PrRow } from '../types';
import { id, modelId, providerId } from './common';

export const prsRequests = {
  'prs:list': z.void(),
  'prs:refresh': z.void(),
  'prs:review': z.object({ prId: z.string().min(1).max(300), accountId: id.nullable(), providerId: providerId.nullable(), modelId: modelId.nullable() }),
  /** markOpened: the user is viewing it (counts pr_review_opened once per open). */
  'prs:getReview': z.object({ reviewId: id, markOpened: z.boolean().optional() }),
  'prs:reviewDefaults': z.void(),
  /** Posts the (edited) draft of a local review to GitHub as the gh user. */
  'prs:postReview': z.object({
    reviewId: id,
    event: z.enum(['COMMENT', 'APPROVE', 'REQUEST_CHANGES', 'PENDING']),
    body: z.string().max(60_000),
    comments: z.array(z.object({ id: z.string().min(1).max(20), body: z.string().max(60_000), replyTo: id.optional() })).max(200),
  }),
  /** The user opened the PR on GitHub: resolves its open inbox items. */
  'prs:seen': z.object({ prId: z.string().min(1).max(300) }),
  /** Who approved / requested changes / is still requested (fetched from GitHub on demand). */
  'prs:reviewers': z.object({ prId: z.string().min(1).max(300) }),
  'prs:merge': z.object({ prId: z.string().min(1).max(300) }),
  'prs:close': z.object({ prId: z.string().min(1).max(300) }),
} as const;

export interface PrsResponses {
  'prs:list': PrListItem[];
  'prs:refresh': GitHubStatus;
  'prs:review': PrReviewInfo;
  'prs:getReview': {
    review: PrReviewInfo;
    pr: PrRow | null;
    note: BrainNote | null;
    history: PrReviewInfo[];
    autonomy: AutonomyLevel;
    proposal: ActionProposal | null;
  };
  'prs:postReview': { review: PrReviewInfo; proposal: ActionProposal; executed: boolean };
  'prs:reviewDefaults': { accountId: string | null; providerId: string | null; modelId: string | null };
  'prs:seen': number;
  'prs:reviewers': PrReviewers;
  'prs:merge': { proposal: ActionProposal; executed: boolean };
  'prs:close': { proposal: ActionProposal; executed: boolean };
}

export interface PrsPushes {
  /** Pull requests, reviews or what the list shows about them changed. */
  'prs:changed': void;
  /** A poll started, moved on or ended and found the list as it was: only `github:status` is new. */
  'prs:polled': void;
}
