import type { NavTarget } from './nav';

export type InboxAction = 'open';

/** One row in the attention inbox, from one of its sources: notifications. */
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
}
