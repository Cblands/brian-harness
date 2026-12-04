import { z } from 'zod';
import type { BrainMetrics, BrainSettings, BrainStatus } from '../brain';
import { id } from './common';

export const brainRequests = {
  /** The brain. */
  'brain:status': z.void(),
  'brain:settings': z.void(),
  'brain:setSettings': z
    .object({
      embeddings: z.boolean().nullable(),
      embeddingAccountId: id.nullable(),
      autoContextDefault: z.boolean(),
      contextK: z.number().int().min(1).max(8),
      contextMaxTokens: z.number().int().min(200).max(4000),
      contextMinSimilarity: z.number().min(0).max(1),
      digests: z.object({ repo: z.boolean(), alert: z.boolean(), agent: z.boolean() }).partial(),
      episodic: z.boolean(),
      exemplars: z.boolean(),
      consolidationCron: z.string().min(9).max(120),
      consolidationEnabled: z.boolean(),
      consolidationBudgetUsd: z.number().min(0.01).max(100),
    })
    .partial(),
  'brain:backfill': z.void(),
  'brain:metrics': z.object({ from: z.number().nullable(), to: z.number() }),
} as const;

export interface BrainResponses {
  'brain:status': BrainStatus;
  'brain:settings': BrainSettings;
  'brain:setSettings': BrainSettings;
  'brain:backfill': { jobId: string | null };
  'brain:metrics': BrainMetrics;
}

export interface BrainPushes {
  'brain:changed': void;
}
