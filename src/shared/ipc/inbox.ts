import { z } from 'zod';
import type { InboxItem } from '../types';

export const inboxRequests = {
  'inbox:list': z.void(),
  'inbox:count': z.void(),
  'inbox:resolve': z.object({ id: z.string().min(1) }),
  /** Mark all as read (proposals are skipped: they need a decision). */
  'inbox:resolveMany': z.object({ ids: z.array(z.string().min(1)).max(2000) }),
} as const;

export interface InboxResponses {
  'inbox:list': InboxItem[];
  'inbox:count': number;
  'inbox:resolve': void;
  'inbox:resolveMany': number;
}

export interface InboxPushes {
  'inbox:changed': { count: number };
}
