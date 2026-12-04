/**
 * Inbox tiers: `attention` items count toward the tray badge and get a banner; `activity`
 * items sit in a collapsed section; `off` creates nothing. Configurable per kind in
 * Settings › GitHub; the defaults are below.
 */
export type InboxTier = 'attention' | 'activity';
export type TierSetting = InboxTier | 'off';

export const INBOX_KINDS = [
  { kind: 'pr_review_requested', label: 'Review requested from me directly', def: 'attention' },
  { kind: 'pr_review_requested_team', label: 'Review requested from one of my teams', def: 'activity' },
  { kind: 'pr_new_team_pr', label: 'Teammate opened a PR (or marked it ready)', def: 'activity' },
  { kind: 'pr_changes_requested', label: 'Changes requested on my PR', def: 'attention' },
  { kind: 'pr_new_comment', label: 'People commented on my PR', def: 'attention' },
  { kind: 'pr_bot_comments', label: 'Bot comments on my PR awaiting comment review', def: 'attention' },
  { kind: 'pr_approved', label: 'Someone approved my PR', def: 'activity' },
  { kind: 'pr_ready_to_merge', label: 'My PR is approved and ready to merge', def: 'attention' },
  { kind: 'pr_bot_review', label: 'A bot approved or reviewed my PR', def: 'activity' },
  { kind: 'pr_ci_failed', label: 'CI failed on my PR', def: 'attention' },
  { kind: 'pr_merge_conflict', label: 'Merge conflict on my PR', def: 'attention' },
  { kind: 'pr_merged', label: 'My PR was merged', def: 'activity' },
  { kind: 'pr_closed', label: 'My PR was closed', def: 'activity' },
  { kind: 'pr_review_ready', label: 'Local review ready', def: 'attention' },
  { kind: 'pr_comment_review_ready', label: 'Comment review ready', def: 'attention' },
  { kind: 'pr_conflicts_resolved', label: 'Conflict resolution ready to push', def: 'attention' },
] as const satisfies readonly { kind: string; label: string; def: TierSetting }[];

export type InboxKind = (typeof INBOX_KINDS)[number]['kind'];
export type InboxTiers = Record<InboxKind, TierSetting>;

export function defaultTiers(): InboxTiers {
  return Object.fromEntries(INBOX_KINDS.map((k) => [k.kind, k.def])) as InboxTiers;
}

export function isInboxKind(kind: string): kind is InboxKind {
  return INBOX_KINDS.some((k) => k.kind === kind);
}

/** Events on a starred teammate's PR that the "starred → attention" switch covers. */
export const STARRED_KINDS: readonly string[] = ['pr_review_requested', 'pr_review_requested_team', 'pr_new_team_pr', 'pr_approved', 'pr_new_comment'];

/**
 * The tier for one event. Bot actors never reach attention. A starred teammate's PR lifts
 * activity to attention (when the switch is on); an explicit "off" stays off.
 */
export function tierFor(tiers: InboxTiers, kind: string, ctx: { starred?: boolean; starredAttention?: boolean; bot?: boolean } = {}): TierSetting {
  const base: TierSetting = isInboxKind(kind) ? tiers[kind] : 'attention';
  if (base === 'off') return 'off';
  if (ctx.bot) return 'activity';
  if (ctx.starred && ctx.starredAttention && STARRED_KINDS.includes(kind)) return 'attention';
  return base;
}
