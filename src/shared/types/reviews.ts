export type ReviewMode = 'agent' | 'diff';
export const REVIEW_EFFORTS = ['default', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
export type ReviewEffort = (typeof REVIEW_EFFORTS)[number];

/** GitHub review event; PENDING leaves the review unsubmitted for the user to finish on GitHub. */
export type ReviewEvent = 'COMMENT' | 'APPROVE' | 'REQUEST_CHANGES' | 'PENDING';

export interface DraftReviewComment {
  id: string;
  path: string;
  line: number | null;
  side: 'RIGHT' | 'LEFT';
  severity: string | null;
  /** 'question' = a question about this line (not a confirmed finding). Missing on older drafts = finding. */
  kind?: 'finding' | 'question';
  body: string;
  /**
   * Where it can go on GitHub: 'line' = an inline comment on a diff line; 'file' = the path
   * is in the PR but the line isn't in the diff (posted as a file-level comment); 'body' =
   * unknown path (added to the review's overall comment).
   */
  anchor: 'line' | 'file' | 'body';
}

/** The proposed GitHub review drafted alongside a local review. */
export interface ReviewDraft {
  event: Exclude<ReviewEvent, 'PENDING'>;
  body: string;
  comments: DraftReviewComment[];
  parseError: string | null;
}

export interface PrReviewInfo {
  id: string;
  prId: string;
  headSha: string | null;
  noteId: string | null;
  accountId: string | null;
  modelId: string | null;
  conversationId: string | null;
  status: 'running' | 'done' | 'error';
  errorText: string | null;
  truncated: boolean;
  createdAt: number;
  finishedAt: number | null;
  /** null for reviews drafted before postable drafts existed. */
  draft: ReviewDraft | null;
  postedAt: number | null;
  postedUrl: string | null;
  postedEvent: ReviewEvent | null;
  /** How it ran; null on reviews from before modes existed (diff). */
  mode: ReviewMode | null;
  /** Agent reviews: the changed source and test files it read (null for diff-only and older reviews). */
  coverage: ReviewCoverage | null;
}

/** Full coverage of an agent review: every changed source and test file's diff should be read. */
export interface ReviewCoverage {
  /** Source and test files changed (generated files and lockfiles don't count). */
  required: number;
  read: number;
  unread: string[];
  /** The whole diff was in the prompt, so every file counts as read. */
  inline: boolean;
  /** The agent was sent back once for files it skipped. */
  followUp: boolean;
}
