import type { InboxTiers } from '../inboxTiers';
import type { PrCommentReview } from './commentReviews';
import type { ConflictResolution } from './conflicts';
import type { PrReviewInfo, ReviewEffort, ReviewMode } from './reviews';

// ---------------------------------------------------------------- GitHub PRs

export type CiState = 'pass' | 'fail' | 'pending' | null;
export type ReviewDecision = 'APPROVED' | 'CHANGES_REQUESTED' | 'REVIEW_REQUIRED' | null;

export interface PrRow {
  id: string;
  repo: string;
  number: number;
  title: string;
  url: string;
  authorLogin: string | null;
  /** Author is a bot account (Dependabot, Renovate, github-actions, …). */
  authorIsBot: boolean;
  isMine: boolean;
  inTeam: boolean;
  isDraft: boolean;
  reviewDecision: ReviewDecision;
  myReviewRequested: boolean;
  ciState: CiState;
  additions: number | null;
  deletions: number | null;
  changedFiles: number | null;
  headRef: string | null;
  baseRef: string | null;
  headSha: string | null;
  /** MERGEABLE | CONFLICTING | UNKNOWN */
  mergeable: string | null;
  /** GitHub mergeStateStatus: CLEAN | BLOCKED | BEHIND | DIRTY | UNSTABLE | HAS_HOOKS | DRAFT | UNKNOWN */
  mergeState: string | null;
  /** The viewer's default merge method for the repo: MERGE | SQUASH | REBASE */
  mergeMethod: string | null;
  /** GraphQL node id (for batched activity lookups). */
  nodeId: string | null;
  createdAt: number;
  updatedAt: number;
  closedAt: number | null;
}

/** A PR row plus its review state, as the PRs view shows it. */
export interface PrListItem extends PrRow {
  latestReview: PrReviewInfo | null;
  priorReviews: number;
  /** The head moved since the latest finished review. */
  reviewOutdated: boolean;
  /** Open inbox items about this PR (approvals, comments, CI, …). */
  unseen: number;
  /** Unresolved review threads (null until first checked). */
  unresolvedThreads: number | null;
  /** Review follow-up: threads from my posted reviews that need me, and how many are followed. */
  followUp: { needsYou: number; tracked: number; ready: boolean } | null;
  latestCommentReview: Pick<PrCommentReview, 'id' | 'status' | 'createdAt' | 'errorText'> | null;
  latestConflictResolution: Pick<ConflictResolution, 'id' | 'status' | 'createdAt' | 'errorText' | 'progress'> | null;
  /** My PRs: the latest pipeline run. */
  pipeline: import('../pipelines').PipelineRowInfo | null;
}

export interface GitHubSettings {
  teammates: string[];
  /** "org/team-slug" */
  teams: string[];
  /** Restrict every query to these owners/orgs (empty = anywhere). */
  owners: string[];
  pollMinutes: number;
  /** Fallback cap when a model can't fetch file diffs (whole files, source first). */
  maxDiffChars: number;
  /** Diffs up to this long go into review prompts whole; longer ones are read per file with a tool. */
  inlineDiffChars: number;
  /** Review follow-up: the threads from reviews I post are followed (replies, new commits). */
  followUp: import('../reviewThreads').ReviewFollowUpSettings;
  /**
   * 'agent': reviews run Claude Code in a read-only checkout of the PR head (needs a Claude
   * subscription account; others fall back to diff). 'diff': one turn over the diff only.
   */
  reviewMode: ReviewMode;
  /** Claude Code --effort for reviews, comment reviews and conflict resolution ('default' = the CLI's own). */
  reviewEffort: ReviewEffort;
  /** Agent reviews also read related repos (Settings › Repos list, then repos the diff names; at most 5). */
  reviewRelated: boolean;
  /** Optional "owner/repo" → local checkout path; otherwise Brian keeps its own clone. */
  localRepos: Record<string, string>;
  /** Include PRs opened by bots (Dependabot, Renovate, …). Off by default. */
  includeBots: boolean;
  /** Include PRs authored by every member of the selected teams (fetched from GitHub). */
  autoTeammates: boolean;
  /** Logins whose PRs get their own "Starred" section (also always subscribed). */
  starred: string[];
  /** Per event kind: attention (badge + banner), activity (quiet section) or off. */
  inboxTiers: InboxTiers;
  /** Any event on a starred teammate's PR goes to attention. */
  starredAttention: boolean;
}

/** One reviewer's latest review state on a PR (from GitHub, fetched when you open the chip). */
export interface PrReviewer {
  login: string;
  isBot: boolean;
  /** When they submitted that review. */
  at: number | null;
  url: string | null;
}

/** Who approved, who asked for changes, and who is still requested: behind the review chip. */
export interface PrReviewers {
  decision: 'APPROVED' | 'CHANGES_REQUESTED' | 'REVIEW_REQUIRED' | null;
  approved: PrReviewer[];
  changesRequested: PrReviewer[];
  /** Approvals or change requests that were dismissed. */
  dismissed: PrReviewer[];
  /** Still requested: people by login, teams as org/slug. */
  requested: { name: string; team: boolean }[];
}

export interface TeamMembers {
  /** "org/slug" → member logins. */
  members: Record<string, string[]>;
  fetchedAt: number | null;
  error: string | null;
}

export interface GitHubStatus {
  ghAvailable: boolean;
  loggedIn: boolean;
  login: string | null;
  detail: string | null;
  lastPollAt: number | null;
  lastPollError: string | null;
  polling: boolean;
}
