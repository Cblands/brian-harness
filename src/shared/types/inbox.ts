import type { AutonomyLevel } from '../autonomy';
import type { InboxTier } from '../inboxTiers';
import type { NavTarget } from './nav';

export type InboxAction = 'open' | 'review_comments' | 'approve';

/** One row in the attention inbox, from one of its sources: notifications, proposals, agent runs. */
export interface InboxItem {
  id: string;
  sourceKind: string;
  title: string;
  body: string;
  createdAt: number;
  actions: InboxAction[];
  target: NavTarget | null;
  /** Low-priority items render muted and sort last. */
  priority: 'low' | 'normal';
  /** Whether "Open" also resolves it (PR items resolve on "Ack" or opening the PR on GitHub). */
  openResolves: boolean;
  /** Label for the resolve action. */
  resolveLabel: string;
  /** External URL (e.g. the PR on GitHub); opening it resolves the item. */
  externalUrl?: string;
  /** Attention counts toward the badge; activity sits in a collapsed section. */
  tier: InboxTier;
  /** When the item was last updated in place (coalesced rows). */
  updatedAt: number | null;
  /** The PR the item is about (for the "Review comments" action). */
  prId?: string;
  /** Proposal rows: what Approve would run, and whether the kind's level lets it run now. */
  proposal?: { id: string; taskKind: string; level: AutonomyLevel; preview: string; expiresAt: number | null };
}
