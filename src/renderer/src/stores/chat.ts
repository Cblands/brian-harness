import { create } from 'zustand';
import type { ChatEvent, ContentBlock, Message } from '@shared/types';
import { api } from '../api';

export interface LiveTurn {
  turnId: string;
  conversationId: string;
  messageId: string;
  text: string;
  thinking: string;
  /** Text, tool calls and results in order (tool turns render these). */
  blocks: ContentBlock[];
  accountId: string | null;
  notices: string[];
}

interface ChatState {
  messages: Record<string, Message[]>;
  live: Record<string, LiveTurn>; // by messageId
  loadConversation(id: string): Promise<void>;
  send(input: {
    conversationId: string;
    text: string;
    accountId: string | null;
    providerId: string | null;
    modelId: string | null;
    tools?: string[];
    skills?: string[];
  }): Promise<void>;
  abort(turnId: string): Promise<void>;
  liveFor(conversationId: string): LiveTurn | undefined;
}

export const useChat = create<ChatState>((set, get) => ({
  messages: {},
  live: {},
  loadConversation: async (id) => {
    const { messages } = await api.invoke('conversations:get', { id });
    set((s) => ({ messages: { ...s.messages, [id]: messages } }));
  },
  send: async (input) => {
    const res = await api.invoke('chat:send', input);
    // A turn can finish (e.g. no eligible account) before this response arrives.
    if (finalized.has(res.assistantMessage.id)) {
      await get().loadConversation(input.conversationId);
      return;
    }
    set((s) => ({
      messages: {
        ...s.messages,
        [input.conversationId]: [...(s.messages[input.conversationId] ?? []), res.userMessage, res.assistantMessage],
      },
      live: {
        ...s.live,
        [res.assistantMessage.id]: s.live[res.assistantMessage.id] ?? {
          turnId: res.turnId,
          conversationId: input.conversationId,
          messageId: res.assistantMessage.id,
          text: '',
          thinking: '',
          blocks: [],
          accountId: input.accountId,
          notices: [],
        },
      },
    }));
  },
  abort: async (turnId) => {
    await api.invoke('chat:abort', { turnId });
  },
  liveFor: (conversationId) => Object.values(get().live).find((l) => l.conversationId === conversationId),
}));

const finalized = new Set<string>();

function applyEvent(batch: ChatEvent): void {
  useChat.setState((s) => {
    let live: LiveTurn = s.live[batch.messageId] ?? {
      turnId: batch.turnId,
      conversationId: batch.conversationId,
      messageId: batch.messageId,
      text: '',
      thinking: '',
      blocks: [],
      accountId: null,
      notices: [],
    };
    let finalMessage: Message | null = null;
    for (const e of batch.events) {
      switch (e.type) {
        case 'text_delta': {
          const last = live.blocks[live.blocks.length - 1];
          const blocks =
            last?.type === 'text'
              ? [...live.blocks.slice(0, -1), { ...last, text: last.text + e.text }]
              : [...live.blocks, { type: 'text' as const, text: e.text }];
          live = { ...live, text: live.text + e.text, blocks };
          break;
        }
        case 'tool_use':
          live = { ...live, blocks: [...live.blocks, { type: 'tool_use', id: e.id, name: e.name, input: e.input }] };
          break;
        case 'tool_result':
          live = { ...live, blocks: [...live.blocks, { type: 'tool_result', toolUseId: e.toolUseId, output: e.output, isError: e.isError }] };
          break;
        case 'file':
          live = { ...live, blocks: [...live.blocks, { type: 'file', name: e.name, path: e.path, mimeType: e.mimeType, size: e.size }] };
          break;
        case 'thinking_delta':
          live = { ...live, thinking: live.thinking + e.text };
          break;
        case 'attempt':
          live = { ...live, accountId: e.accountId };
          break;
        case 'failover':
          // The next account starts from scratch; discard the partial answer.
          live = { ...live, text: '', thinking: '', blocks: [], notices: [...live.notices, e.reason] };
          break;
        case 'final':
          finalMessage = e.message;
          break;
      }
    }
    const liveMap = { ...s.live };
    let messages = s.messages;
    if (finalMessage) {
      finalized.add(batch.messageId);
      delete liveMap[batch.messageId];
      const list = messages[batch.conversationId];
      const f = finalMessage;
      if (list?.some((m) => m.id === f.id)) {
        messages = { ...messages, [batch.conversationId]: list.map((m) => (m.id === f.id ? f : m)) };
      }
    } else {
      liveMap[batch.messageId] = live;
    }
    return { live: liveMap, messages };
  });
}

export function initChatSync(): () => void {
  const off = api.on('chat:event', applyEvent);
  // Re-attach to turns that were running before a renderer reload.
  void api.invoke('chat:activeTurns').then((turns) => {
    useChat.setState((s) => {
      const live = { ...s.live };
      for (const t of turns) {
        live[t.messageId] ??= { ...t, text: '', thinking: '', blocks: [], accountId: null, notices: [] };
      }
      return { live };
    });
  });
  return off;
}
