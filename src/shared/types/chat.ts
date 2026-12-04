import type { ContextSource } from './brain';
import type { UsageReport } from './usage';

export interface Conversation {
  id: string;
  title: string;
  personaId: string | null;
  defaultAccountId: string | null;
  defaultProviderId: string | null;
  defaultModelId: string | null;
  /** Tools picked in the composer (registry names), remembered per conversation. */
  tools: string[];
  /** Skills picked in the composer (SkillOption ids), remembered per conversation. */
  skills: string[];
  /** Relevant brain notes are added to each turn (composer toggle). */
  autoContext: boolean;
  archived: boolean;
  createdAt: number;
  updatedAt: number;
}

export type ContentBlock =
  | { type: 'text'; text: string }
  | { type: 'thinking'; text: string }
  // Tool calls in chat.
  | { type: 'tool_use'; id: string; name: string; input: unknown }
  | { type: 'tool_result'; toolUseId: string; output: string; isError: boolean }
  /** A file the model produced (skills / code execution), saved under the conversation's attachments folder. */
  | { type: 'file'; name: string; path: string; mimeType: string | null; size: number };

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
  /** Provider the turn was resolved to (model ids aren't unique across providers). */
  providerId?: string;
  attempts?: TurnAttempt[];
  skipped?: { accountId: string; reason: string }[];
  servedModel?: string;
  stopReason?: string;
  origin?: TurnOrigin;
  /** Tools offered to the model this turn. */
  tools?: string[];
  /** Small notes shown under the turn (e.g. tools or skills dropped on failover). */
  notices?: string[];
  /** Skills (and provider tools) the serving account ran this turn with. */
  skills?: string[];
  /** Earlier messages left out so the turn fit the model's context window. */
  contextOmitted?: { messages: number; tokens: number };
  /** Brain notes added to this turn's prompt (auto-context). */
  contextUsed?: ContextSource[];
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

/** Who initiated a turn. Agents reuse the orchestrator with their own origin. */
export type TurnOrigin =
  | { kind: 'user' }
  | { kind: 'agent'; agentId: string; runId: string }
  | { kind: 'pr_review'; prId: string; reviewId: string }
  | { kind: 'pipeline'; prId: string; runId: string; stageRunId: string }
  | { kind: 'investigation'; alertId: string; investigationId: string };

export type ErrorKind = 'rate_limit' | 'auth' | 'unavailable' | 'overloaded' | 'aborted' | 'other';

export type StreamEvent =
  | { type: 'text_delta'; text: string }
  | { type: 'thinking_delta'; text: string }
  | { type: 'tool_use'; id: string; name: string; input: unknown }
  | { type: 'tool_result'; toolUseId: string; output: string; isError: boolean }
  | { type: 'file'; name: string; path: string; mimeType: string | null; size: number }
  | { type: 'usage'; usage: UsageReport }
  | { type: 'session'; sessionId: string }
  | { type: 'rate_limit_window'; kind: string; resetsAt: number | null; status: string | null; remaining?: number | null; label?: string | null }
  | { type: 'rate_limited'; resetsAt: number | null; message: string }
  | { type: 'done'; stopReason?: string; servedModel?: string; raw?: unknown }
  | { type: 'error'; kind: ErrorKind; message: string };

/** Orchestrator-level events pushed to the renderer on `chat:event`. */
export type TurnEvent =
  | StreamEvent
  | { type: 'attempt'; accountId: string; modelId: string | null }
  | { type: 'failover'; fromAccountId: string; reason: string }
  | { type: 'final'; message: Message };

export interface ChatEvent {
  turnId: string;
  conversationId: string;
  messageId: string;
  events: TurnEvent[];
}
