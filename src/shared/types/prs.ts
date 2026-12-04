import type { PrReviewInfo, ReviewEffort } from './reviews';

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
}

export interface GitHubSettings {
  teammates: string[];
  /** "org/team-slug" */
  teams: string[];
  /** Restrict every query to these owners/orgs (empty = anywhere). */
  owners: string[];
  pollMinutes: number;
  /** Cap on the diff sent with a review (whole files, source first). */
  maxDiffChars: number;
  /** Claude Code --effort for reviews ('default' = the CLI's own). */
  reviewEffort: ReviewEffort;
  /** Include PRs authored by every member of the selected teams (fetched from GitHub). */
  autoTeammates: boolean;
  /** Logins whose PRs get their own "Starred" section (also always subscribed). */
  starred: string[];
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
