import { z } from 'zod';
import type { JobInfo, ProcessLog, ProcessRow } from '../types';

export const processesRequests = {
  'jobs:list': z.void(),
  'processes:list': z.object({ limit: z.number().int().min(1).max(500).optional() }).optional(),
  /** Log entries after `afterId` (0 = all). */
  'processes:logs': z.object({ id: z.string().min(1).max(300), afterId: z.number().int().min(0).optional() }),
  /** Re-runs a finished process with the same inputs; returns the new process id. */
  'processes:retry': z.object({ id: z.string().min(1).max(300) }),
  'processes:clearFinished': z.void(),
  'jobs:cancel': z.object({ id: z.string().min(1).max(300) }),
} as const;

export interface ProcessesResponses {
  'jobs:list': JobInfo[];
  'processes:list': ProcessRow[];
  'processes:logs': ProcessLog[];
  'processes:retry': string;
  'processes:clearFinished': number;
  'jobs:cancel': boolean;
}

export interface ProcessesPushes {
  'jobs:changed': JobInfo[];
}
