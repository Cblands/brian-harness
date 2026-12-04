export interface Conversation {
  id: string;
  title: string;
  personaId: string | null;
  defaultAccountId: string | null;
  defaultModelId: string | null;
  archived: boolean;
  createdAt: number;
  updatedAt: number;
}

export type ContentBlock = { type: 'text'; text: string } | { type: 'thinking'; text: string };

export interface MessageContent {
  blocks: ContentBlock[];
  /**
   * Provider-native assistant content (e.g. Anthropic blocks incl. signed thinking).
   * Stored as received; replay sends text only.
   */
  raw?: unknown;
}

export type MessageStatus = 'pending' | 'streaming' | 'complete' | 'error' | 'aborted';

export interface TurnAttempt {
  accountId: string;
  modelId: string | null;
  outcome: 'ok' | 'rate_limited' | 'auth' | 'unavailable' | 'error' | 'aborted';
  detail?: string;
  at: number;
}

export interface MessageMeta {
  attempts?: TurnAttempt[];
  skipped?: { accountId: string; reason: string }[];
  servedModel?: string;
  stopReason?: string;
}

export interface Message {
  id: string;
  conversationId: string;
  seq: number;
  role: 'user' | 'assistant' | 'system';
  content: MessageContent;
  accountId: string | null;
  modelId: string | null;
  backendSessionId: string | null;
  status: MessageStatus;
  errorText: string | null;
  meta: MessageMeta;
  createdAt: number;
}
