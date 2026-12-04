import { z } from 'zod';
import type { ConfigExport, ImportSummary } from '../types';

export const setupRequests = {
  /** path omitted = show a save/open dialog. */
  'config:export': z.object({ path: z.string().min(1).optional() }).optional(),
  'config:import': z.object({ path: z.string().min(1).optional() }).optional(),
} as const;

export interface SetupResponses {
  /** null when the dialog was cancelled. */
  'config:export': { path: string; config: ConfigExport } | null;
  'config:import': { path: string; summary: ImportSummary } | null;
}
