import { z } from 'zod';
import type { InboxItem, InboxLearnRow, MuteInfo } from '../types';
import { id } from './common';

export const inboxRequests = {
  'inbox:list': z.void(),
  'inbox:count': z.void(),
  'inbox:resolve': z.object({ id: z.string().min(1) }),
  /** Mark all as read (proposals are skipped: they need a decision). */
  'inbox:resolveMany': z.object({ ids: z.array(z.string().min(1)).max(2000) }),
  /** The user opened the item (Open or GitHub ↗); feeds Metrics' opened rate. */
  'inbox:opened': z.object({ id: z.string().min(1) }),
  /** Per kind over 30 days: raised vs opened vs resolved without opening. */
  'inbox:learn': z.void(),
  'mutes:list': z.void(),
  /** days null = forever. */
  'mutes:add': z.object({ kind: z.enum(['pr', 'repo', 'author']), value: z.string().min(1).max(300), days: z.number().positive().max(3650).nullable() }),
  'mutes:remove': z.object({ id }),
} as const;

export interface InboxResponses {
  'inbox:list': InboxItem[];
  'inbox:count': number;
  'inbox:resolve': void;
  'inbox:resolveMany': number;
  'inbox:opened': void;
  'inbox:learn': InboxLearnRow[];
  'mutes:list': MuteInfo[];
  'mutes:add': MuteInfo[];
  'mutes:remove': MuteInfo[];
}

export interface InboxPushes {
  'inbox:changed': { count: number };
}
