import { z } from 'zod';
import type { AuditEntry } from '../audit';

export const auditRequests = {
  /**
   * One page of the audit log, newest first: every write to an outside system and every repository
   * command that ran (Settings › Autonomy). With no argument, the newest page. `query` keeps the
   * rows that hold every word of it; `before` starts the page after a row already shown.
   */
  'audit:recent': z
    .object({
      query: z.string().max(200).optional(),
      before: z.object({ at: z.number(), id: z.string().min(1).max(64) }).optional(),
    })
    .optional(),
} as const;

export interface AuditResponses {
  'audit:recent': AuditEntry[];
}
