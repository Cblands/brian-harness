export interface SearchHit {
  kind: 'message' | 'conversation';
  conversationId: string;
  conversationTitle: string;
  messageId: string | null;
  role: string | null;
  snippet: string;
  createdAt: number;
}
