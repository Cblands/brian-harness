import { z } from 'zod';
import type { DigestInfo } from '../brain';

export const digestsRequests = {
  'brain:digests': z.void(),
  'brain:refreshDigest': z.object({ scope: z.string().min(3).max(300) }),
} as const;

export interface DigestsResponses {
  'brain:digests': DigestInfo[];
  'brain:refreshDigest': DigestInfo;
}
