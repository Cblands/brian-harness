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
  /** Label for the resolve action. */
  resolveLabel: string;
}
