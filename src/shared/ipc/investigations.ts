import { z } from 'zod';
import type { Investigation } from '../oncall';
import { id, modelId, providerId } from './common';

export const investigationsRequests = {
  /** Investigate / Re-investigate (account/model omitted = the built-in agent's). */
  'alerts:investigate': z.object({
    id,
    accountId: id.nullable().optional(),
    providerId: providerId.nullable().optional(),
    modelId: modelId.nullable().optional(),
  }),
} as const;

export interface InvestigationsResponses {
  'alerts:investigate': Investigation;
}
