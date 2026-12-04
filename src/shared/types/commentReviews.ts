export interface ReviewThreadComment {
  author: string | null;
  body: string;
  createdAt: number;
  url: string | null;
}

export interface ReviewThread {
  /** GraphQL node id (PRRT_…). */
  id: string;
  path: string | null;
  line: number | null;
  isOutdated: boolean;
  diffHunk: string | null;
  comments: ReviewThreadComment[];
}

export type CommentActionKind = 'reply' | 'reply_and_resolve' | 'resolve' | 'change_code' | 'none';

export interface CommentAction {
  threadId: string;
  /** Short label used in the doc (T1, T2…). */
  label: string;
  kind: CommentActionKind;
  reply: string;
  rationale: string;
  status: 'proposed' | 'done' | 'failed' | 'skipped';
  /** Posted reply URL, or the error. */
  result: string | null;
  performedAt: number | null;
}

export interface PrCommentReview {
  id: string;
  prId: string;
  headSha: string | null;
  noteId: string | null;
  accountId: string | null;
  modelId: string | null;
  conversationId: string | null;
  status: 'running' | 'done' | 'error';
  errorText: string | null;
  threads: ReviewThread[];
  actions: CommentAction[];
  createdAt: number;
  finishedAt: number | null;
}
