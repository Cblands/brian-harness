import type { PrRow } from './types';

export type MergeBadgeTone = 'ok' | 'warn' | 'bad' | 'muted';

export interface MergeBadge {
  label: string;
  tone: MergeBadgeTone;
  title: string;
  /** Conflicts: the badge starts an agent resolution (own PRs only). */
  conflicts: boolean;
  /** Whether Brian may offer Merge (GitHub will still enforce its own rules). */
  canMerge: boolean;
}

/**
 * Maps GitHub's mergeStateStatus (plus the older mergeable flag) to one badge. "Approved" and
 * "mergeable" are separate: an approved PR can still be behind, blocked, or conflicting.
 */
export function mergeBadge(pr: Pick<PrRow, 'mergeState' | 'mergeable' | 'isDraft' | 'closedAt'>): MergeBadge | null {
  if (pr.closedAt) return null;
  const state = pr.mergeState ?? null;
  if (state === 'DIRTY' || pr.mergeable === 'CONFLICTING') {
    return { label: 'conflicts', tone: 'bad', title: 'Merge conflicts with the base branch', conflicts: true, canMerge: false };
  }
  switch (state) {
    case 'CLEAN':
    case 'HAS_HOOKS':
      return { label: 'mergeable', tone: 'ok', title: 'Ready to merge', conflicts: false, canMerge: true };
    case 'UNSTABLE':
      return {
        label: 'mergeable · checks failing',
        tone: 'warn',
        title: 'Mergeable, but some non-required checks are failing',
        conflicts: false,
        canMerge: true,
      };
    case 'BEHIND':
      return { label: 'behind base', tone: 'warn', title: 'The branch must be updated with the base branch before merging', conflicts: false, canMerge: false };
    case 'BLOCKED':
      return { label: 'blocked', tone: 'warn', title: 'Blocked by branch protection (required reviews or checks)', conflicts: false, canMerge: false };
    case 'DRAFT':
      return null;
    case 'UNKNOWN':
    case null:
      return pr.isDraft
        ? null
        : { label: 'merge state pending', tone: 'muted', title: 'GitHub is still computing mergeability', conflicts: false, canMerge: false };
    default:
      return { label: state.toLowerCase(), tone: 'muted', title: `Merge state ${state}`, conflicts: false, canMerge: false };
  }
}
