export interface SearchHit {
  kind: 'message' | 'conversation' | 'note';
  /** For 'note' hits: the brain note and (for reviews) the PR review it belongs to. */
  noteId?: string;
  reviewId?: string | null;
  conversationId: string;
  conversationTitle: string;
  messageId: string | null;
  role: string | null;
  snippet: string;
  createdAt: number;
}
