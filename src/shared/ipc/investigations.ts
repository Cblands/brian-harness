import { z } from 'zod';
import type { AlertFix, Investigation } from '../oncall';
import { id, modelId, providerId } from './common';

export const investigationsRequests = {
  /** Plan a fix for a real alert (a powerful model reads the incident's repos; nothing changes). */
  'alerts:planFix': z.object({ id }),
  /** Implement a planned fix and open a draft PR per repo (repos omitted = every planned repo). */
  'alerts:openFixPrs': z.object({ fixId: id, repos: z.array(z.string().min(3).max(200)).max(10).optional() }),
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
  'alerts:planFix': AlertFix;
  'alerts:openFixPrs': AlertFix;
}
