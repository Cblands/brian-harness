import { z } from 'zod';
import type { MetricsSummary } from '../types';

export const metricsRequests = {
  /** from null = all time. */
  'metrics:summary': z.object({ from: z.number().int().nonnegative().nullable(), to: z.number().int().positive() }),
} as const;

export interface MetricsResponses {
  'metrics:summary': MetricsSummary;
}
