import type { PrRow, ReviewThreadComment } from './types';

/**
 * Review follow-up: the threads Brian posted for me on others' PRs (one per posted comment),
 * followed after posting. `waiting` = on the author; `needs_you` = a reply or a check needs me;
 * `resolved` = closed on GitHub (by Brian after verifying a fix, by the author or by me);
 * `skipped` = I chose to leave it.
 */
export type ThreadState = 'waiting' | 'needs_you' | 'resolved' | 'skipped';

/** What the last check found. */
export const THREAD_VERDICTS = ['fixed', 'not_fixed', 'partly', 'pushback', 'question', 'later', 'thanks'] as const;
export type ThreadVerdict = (typeof THREAD_VERDICTS)[number];

export interface TrackedThread {
  id: string;
  prId: string;
  /** The review (pr_reviews) that posted it, and the draft comment it came from. */
  reviewId: string;
  draftCommentId: string | null;
  /** GitHub review thread node id; null until a poll matches the posted comment. */
  threadId: string | null;
  path: string | null;
  line: number | null;
  /** The comment as posted. */
  body: string;
  severity: string | null;
  kind: string | null;
  state: ThreadState;
  verdict: ThreadVerdict | null;
  /** Brian's one-line reason ("Line 42 now stops on 4xx (3f2a1c)"). */
  note: string | null;
  /** A drafted reply, when one is warranted. */
  draft: string | null;
  /** The check suggests resolving (later / thanks / fixed but resolving needs approval). */
  suggestResolve: boolean;
  resolvedBy: 'brian' | 'author' | 'me' | null;
  isResolved: boolean;
  comments: ReviewThreadComment[];
  /** Comments already looked at by a check. */
  seenCount: number;
  checkedHead: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface ThreadWatch {
  prId: string;
  /** The PR head as last seen, and since when (a check waits for pushing to stop). */
  head: string | null;
  headChangedAt: number | null;
  /** The head the last check looked at. */
  checkedHead: string | null;
  checksDay: string | null;
  checksToday: number;
  lastPolledAt: number | null;
  lastCheckedAt: number | null;
  lastError: string | null;
  /** Lines changed since the review outside its threads' files (a re-review is suggested over the threshold). */
  outsideChanges: number;
  /** Merged or closed: no longer followed. */
  closed: boolean;
}

export interface PrThreadsView {
  pr: PrRow | null;
  threads: TrackedThread[];
  watch: ThreadWatch | null;
  needsYou: number;
  /** Every thread is settled (resolved or skipped) and none are waiting: approving is the next step. */
  readyToApprove: boolean;
  /** When the next check may run (the head is waiting for pushing to stop), if one is due. */
  checkAfter: number | null;
  checking: boolean;
  /** Lines changed outside the threads since the review warrant a re-review. */
  suggestReReview: boolean;
}

/** Settings › GitHub › Review follow-up. */
export interface ReviewFollowUpSettings {
  enabled: boolean;
  /** Wait this long after the last push before checking. */
  quietMinutes: number;
  /** At most this many checks per PR per day. */
  dailyCap: number;
  /** Lines changed outside the threads that make Brian suggest a re-review. */
  reReviewLines: number;
}
