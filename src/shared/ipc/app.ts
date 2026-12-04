import { z } from 'zod';
import type { BackendStatus } from '../types';

export const appRequests = {
  'backends:status': z.void(),
} as const;

export interface AppResponses {
  'backends:status': BackendStatus[];
}
