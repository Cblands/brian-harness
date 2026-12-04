import { z } from 'zod';
import type { ModelInfo, ProviderInfo } from '../types';
import { id, modelId, providerId } from './common';

const family = z.enum(['anthropic', 'openai']);
const baseUrl = z
  .string()
  .url()
  .refine((u) => /^https?:\/\//.test(u), 'must be http(s)')
  .nullable();
const price = z.number().min(0).nullable();

export const modelsRequests = {
  'providers:list': z.void(),
  'providers:create': z.object({ id: providerId, label: z.string().min(1).max(80), family, baseUrl }),
  'providers:update': z.object({
    id: providerId,
    patch: z.object({ label: z.string().min(1).max(80), baseUrl, enabled: z.boolean() }).partial(),
  }),
  'providers:delete': z.object({ id: providerId }),
  'models:list': z.object({ provider: providerId.optional() }).optional(),
  'models:refresh': z.object({ accountId: id }),
  /** Runs the scheduled catalog refresh now (every provider with an API-key account). */
  'models:checkNow': z.void(),
  /** Puts a model back on the bundled price. */
  'models:useBundlePrice': z.object({ provider: providerId, id: modelId }),
  'models:create': z.object({
    provider: providerId,
    id: modelId,
    displayName: z.string().min(1).max(120),
    inPrice: price,
    outPrice: price,
    cacheReadPrice: price,
    cacheWritePrice: price,
    contextWindow: z.number().int().positive().nullable(),
  }),
  'models:update': z.object({
    provider: providerId,
    id: modelId,
    patch: z
      .object({
        displayName: z.string().min(1).max(120),
        inPrice: price,
        outPrice: price,
        cacheReadPrice: price,
        cacheWritePrice: price,
        contextWindow: z.number().int().positive().nullable(),
        enabled: z.boolean(),
      })
      .partial(),
  }),
  'models:delete': z.object({ provider: providerId, id: modelId }),
} as const;

export interface ModelsResponses {
  'providers:list': ProviderInfo[];
  'providers:create': ProviderInfo;
  'providers:update': ProviderInfo;
  'providers:delete': void;
  'models:list': ModelInfo[];
  'models:refresh': { models: ModelInfo[]; added: number; deprecated: number };
  'models:checkNow': { added: number; deprecated: number; error: string | null };
  'models:useBundlePrice': ModelInfo;
  'models:create': ModelInfo;
  'models:update': ModelInfo;
  'models:delete': void;
}

export interface ModelsPushes {
  'providers:changed': void;
  'models:changed': void;
}
