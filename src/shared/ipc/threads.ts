import { z } from 'zod';
import type { PrThreadsView, TrackedThread } from '../reviewThreads';
import { id } from './common';

export const threadsRequests = {
  /** Review follow-up: the threads from my posted reviews on a PR. */
  'threads:view': z.object({ prId: z.string().min(1).max(300) }),
  'threads:post': z.object({
    items: z
      .array(z.object({ id, body: z.string().min(1).max(60_000) }))
      .min(1)
      .max(100),
  }),
  'threads:resolve': z.object({ ids: z.array(id).min(1).max(100) }),
  'threads:skip': z.object({ id, skipped: z.boolean() }),
  'threads:setDraft': z.object({ id, draft: z.string().max(60_000).nullable() }),
  'threads:checkNow': z.object({ prId: z.string().min(1).max(300) }),
  'threads:approve': z.object({ prId: z.string().min(1).max(300) }),
  /** For a review's draft: which comments repeat an open thread (draft comment id → thread). */
  'threads:duplicates': z.object({ reviewId: id }),
} as const;

export interface ThreadsResponses {
  'threads:view': PrThreadsView;
  'threads:post': { executed: boolean };
  'threads:resolve': { executed: boolean };
  'threads:skip': TrackedThread;
  'threads:setDraft': TrackedThread;
  'threads:checkNow': PrThreadsView;
  'threads:approve': { executed: boolean };
  'threads:duplicates': Record<string, { threadId: string; path: string | null; line: number | null; body: string }>;
}
