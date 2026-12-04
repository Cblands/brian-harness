export const REVIEW_EFFORTS = ['default', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
export type ReviewEffort = (typeof REVIEW_EFFORTS)[number];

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
}
