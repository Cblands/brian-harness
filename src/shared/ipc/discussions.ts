import { z } from 'zod';
import { DISCUSSION_KINDS, type DiscussionInfo, type DiscussionVersion } from '../discussions';
import { id } from './common';

export const discussionsRequests = {
  /** Discussions: chat with the agent behind an output; Update Findings writes a new output (local only). */
  'discussions:open': z.object({ kind: z.enum(DISCUSSION_KINDS), refId: id }),
  'discussions:find': z.object({ kind: z.enum(DISCUSSION_KINDS), refId: id }),
  'discussions:forConversation': z.object({ conversationId: id }),
  'discussions:update': z.object({ id }),
} as const;

export interface DiscussionsResponses {
  'discussions:open': DiscussionInfo;
  'discussions:find': DiscussionInfo | null;
  'discussions:forConversation': DiscussionInfo | null;
  'discussions:update': { discussion: DiscussionInfo; version: DiscussionVersion };
}

export interface DiscussionsPushes {
  /** A discussion opened, started or finished an update. */
  'discussions:changed': void;
}
