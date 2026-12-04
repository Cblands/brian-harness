import { z } from 'zod';
import type { ProfileInfo } from '../profile';

export const profileRequests = {
  /** The brain's core profile. */
  'profile:get': z.void(),
  'profile:set': z.object({ markdown: z.string().max(100_000) }),
} as const;

export interface ProfileResponses {
  'profile:get': ProfileInfo;
  'profile:set': ProfileInfo;
}
