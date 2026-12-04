import { z } from 'zod';
import type { UsageSummary } from '../types';
import { period } from './common';

export const usageRequests = {
  'usage:summary': z.object({ period }),
} as const;

export interface UsageResponses {
  'usage:summary': UsageSummary;
}

export interface UsagePushes {
  'usage:changed': void;
}
