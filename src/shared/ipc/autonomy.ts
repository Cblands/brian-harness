import { z } from 'zod';
import { AUTONOMY_LEVELS, type TaskTypeInfo } from '../autonomy';
import type { ActionProposal } from '../types';
import { id } from './common';

export const autonomyRequests = {
  'proposals:list': z
    .object({
      status: z.enum(['proposed', 'approved', 'executing', 'executed', 'rejected', 'failed', 'expired']).optional(),
      limit: z.number().int().min(1).max(500).optional(),
    })
    .optional(),
  /** raise: the kind is at Propose; lift it to Act with approval first (the user chose to). */
  'proposals:approve': z.object({ id, raise: z.boolean().optional() }),
  'proposals:reject': z.object({ id }),
  'autonomy:list': z.void(),
  'autonomy:set': z.object({ kind: z.string().min(1).max(200), level: z.enum(AUTONOMY_LEVELS) }),
  /** The panic button: every task kind back to observe. Returns how many changed. */
  'autonomy:panic': z.void(),
} as const;

export interface AutonomyResponses {
  'proposals:list': ActionProposal[];
  'proposals:approve': ActionProposal;
  'proposals:reject': ActionProposal;
  'autonomy:list': TaskTypeInfo[];
  'autonomy:set': TaskTypeInfo[];
  'autonomy:panic': number;
}

export interface AutonomyPushes {
  'autonomy:changed': void;
}
