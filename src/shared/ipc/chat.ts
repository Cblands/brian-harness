import { z } from 'zod';
import type { ChatEvent, Conversation, Message, Persona, SearchHit } from '../types';
import { id, modelId, providerId } from './common';

export const chatRequests = {
  'personas:list': z.void(),
  'personas:create': z.object({ name: z.string().min(1).max(80), systemPrompt: z.string().max(100_000) }),
  'personas:update': z.object({
    id,
    patch: z.object({ name: z.string().min(1).max(80), systemPrompt: z.string().max(100_000) }).partial(),
  }),
  'personas:delete': z.object({ id }),
  'conversations:list': z.object({ archived: z.boolean().optional() }).optional(),
  'conversations:get': z.object({ id }),
  'conversations:create': z
    .object({ personaId: id.nullable(), accountId: id.nullable(), providerId: providerId.nullable(), modelId: modelId.nullable() })
    .partial()
    .optional(),
  'conversations:update': z.object({
    id,
    patch: z
      .object({
        title: z.string().min(1).max(200),
        personaId: id.nullable(),
        defaultAccountId: id.nullable(),
        defaultProviderId: providerId.nullable(),
        defaultModelId: modelId.nullable(),
        archived: z.boolean(),
        tools: z.array(z.string().min(1).max(200)).max(200),
        skills: z.array(z.string().min(1).max(300)).max(50),
        autoContext: z.boolean(),
      })
      .partial(),
  }),
  'conversations:delete': z.object({ id }),
  'chat:send': z.object({
    conversationId: id,
    text: z.string().min(1).max(500_000),
    /** null = policy picks (Auto). */
    accountId: id.nullable(),
    /** Provider of modelId; null = infer from the account or model. */
    providerId: providerId.nullable().optional(),
    /** null = backend default model. */
    modelId: modelId.nullable(),
    /** Registry tools the model may call this turn. */
    tools: z.array(z.string().min(1).max(200)).max(200).optional(),
    /** Skills and provider tools picked for this turn (SkillOption ids). */
    skills: z.array(z.string().min(1).max(300)).max(50).optional(),
  }),
  'chat:abort': z.object({ turnId: id }),
  'chat:activeTurns': z.void(),
  'search:query': z.object({ q: z.string().min(1).max(500), limit: z.number().int().positive().max(200).optional() }),
} as const;

export interface ChatResponses {
  'personas:list': Persona[];
  'personas:create': Persona;
  'personas:update': Persona;
  'personas:delete': void;
  'conversations:list': Conversation[];
  'conversations:get': { conversation: Conversation; messages: Message[] };
  'conversations:create': Conversation;
  'conversations:update': Conversation;
  'conversations:delete': void;
  'chat:send': { turnId: string; userMessage: Message; assistantMessage: Message };
  'chat:abort': void;
  'chat:activeTurns': { turnId: string; conversationId: string; messageId: string }[];
  'search:query': SearchHit[];
}

export interface ChatPushes {
  'chat:event': ChatEvent;
  'conversations:changed': void;
}
