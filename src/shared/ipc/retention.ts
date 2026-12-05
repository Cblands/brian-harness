import { z } from 'zod';
import { HISTORY_DAYS_MIN, type RetentionInfo } from '../retention';

export const retentionRequests = {
  /** How long history is kept (Settings › General). */
  'retention:get': z.void(),
  /** Changes it, and cleans up at once. A shorter period deletes data, so it asks first (src/main/ipc/policy.ts). */
  'retention:set': z.object({
    days: z
      .number()
      .int()
      .max(3650)
      .refine((d) => d === 0 || d >= HISTORY_DAYS_MIN, `Keep at least ${HISTORY_DAYS_MIN} days, or 0 to keep everything`),
  }),
} as const;

export interface RetentionResponses {
  'retention:get': RetentionInfo;
  'retention:set': RetentionInfo;
}
