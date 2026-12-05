import { z } from 'zod';
import type { AuditEntry } from '../audit';

export const auditRequests = {
  /** The newest rows of the audit log: every write to an outside system and every repository command that ran (Settings › Autonomy). */
  'audit:recent': z.void(),
} as const;

export interface AuditResponses {
  'audit:recent': AuditEntry[];
}
