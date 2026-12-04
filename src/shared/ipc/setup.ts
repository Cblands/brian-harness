import { z } from 'zod';
import type { ConfigExport, ImportSummary } from '../types';

export const setupRequests = {
  /** path omitted = show a save/open dialog. */
  'config:export': z.object({ path: z.string().min(1).optional() }).optional(),
  'config:import': z.object({ path: z.string().min(1).optional() }).optional(),
  /** First run (no accounts): whether the one-time start choice is still to be made. */
  'setup:firstRun': z.void(),
  /** The one-time start choice: everything at Observe, or import a teammate's config file. */
  'setup:choose': z.object({ choice: z.enum(['observe', 'import']), path: z.string().min(1).optional() }),
} as const;

export interface SetupResponses {
  /** null when the dialog was cancelled. */
  'config:export': { path: string; config: ConfigExport } | null;
  'config:import': { path: string; summary: ImportSummary } | null;
  'setup:firstRun': { pending: boolean };
  'setup:choose': { pending: boolean; imported: { path: string; summary: ImportSummary } | null };
}
