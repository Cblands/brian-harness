import { z } from 'zod';
import type { BrainNote, GitHubStatus, PrListItem, PrReviewers, PrReviewInfo, PrRow } from '../types';
import { id, modelId, providerId } from './common';

export const prsRequests = {
  'prs:list': z.void(),
  'prs:refresh': z.void(),
  'prs:review': z.object({ prId: z.string().min(1).max(300), accountId: id.nullable(), providerId: providerId.nullable(), modelId: modelId.nullable() }),
  /** markOpened: the user is viewing it (counts pr_review_opened once per open). */
  'prs:getReview': z.object({ reviewId: id, markOpened: z.boolean().optional() }),
  'prs:reviewDefaults': z.void(),
  /** The user opened the PR on GitHub: resolves its open inbox items. */
  'prs:seen': z.object({ prId: z.string().min(1).max(300) }),
  /** Who approved / requested changes / is still requested (fetched from GitHub on demand). */
  'prs:reviewers': z.object({ prId: z.string().min(1).max(300) }),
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
  };
  'prs:reviewDefaults': { accountId: string | null; providerId: string | null; modelId: string | null };
  'prs:seen': number;
  'prs:reviewers': PrReviewers;
}

export interface PrsPushes {
  'prs:changed': void;
}
