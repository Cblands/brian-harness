import { z } from 'zod';
import type { UsageSummary, UsageSyncInfo } from '../types';
import { id, period } from './common';

export const usageRequests = {
  'usage:summary': z.object({ period }),
  /** accountId omitted = every account. */
  'usage:sync': z.object({ accountId: id.optional() }).optional(),
} as const;

export interface UsageResponses {
  'usage:summary': UsageSummary;
  'usage:sync': UsageSyncInfo[];
}

export interface UsagePushes {
  'usage:changed': void;
}
