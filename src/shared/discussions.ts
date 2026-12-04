import type { NavTarget } from './types';

/**
 * Discussions: chatting with the agent behind one of its outputs. Update Findings has the agent
 * rewrite its output with what the chat established, as a new output next to the old one (local
 * only: nothing is posted or written outside Brian).
 */
export const DISCUSSION_KINDS = ['investigation', 'pr_review', 'comment_review', 'pipeline_note', 'fix_plan', 'note', 'thread'] as const;
export type DiscussionKind = (typeof DISCUSSION_KINDS)[number];

export interface DiscussionVersion {
  /** The new output's id (review, investigation, fix, note…). */
  refId: string;
  title: string;
  target: NavTarget;
  at: number;
}

export interface DiscussionInfo {
  id: string;
  kind: DiscussionKind;
  refId: string;
  conversationId: string;
  title: string;
  /** Where the original output is. */
  target: NavTarget | null;
  /** Update Findings is possible (false for reports you can only ask about, e.g. a fix's commit). */
  canUpdate: boolean;
  /** Why the discussion can't continue right now (e.g. its pipeline is running). */
  blocked: string | null;
  versions: DiscussionVersion[];
  updating: boolean;
  createdAt: number;
  updatedAt: number;
}
