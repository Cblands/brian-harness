import type { CiState, ReviewDecision } from '@shared/types';

export interface GhReviewPayload {
  commit_id?: string;
  body: string;
  event?: 'COMMENT' | 'APPROVE' | 'REQUEST_CHANGES';
  comments: ({ path: string; body: string } & ({ line: number; side: 'RIGHT' | 'LEFT' } | { subject_type: 'file' }))[];
}

export interface GhSearchPr {
  nodeId: string;
  /** GitHub marks bot authors with the Bot type (their login has no [bot] suffix here). */
  isBot: boolean;
  mergeable: string | null;
  mergeState: string | null;
  mergeMethod: string | null;
  repo: string;
  number: number;
  title: string;
  url: string;
  authorLogin: string | null;
  isDraft: boolean;
  createdAt: number;
  updatedAt: number;
  reviewDecision: ReviewDecision;
  ciState: CiState;
  additions: number;
  deletions: number;
  changedFiles: number;
  headRef: string;
  baseRef: string;
  headSha: string;
  /** Label names (agent event filters). */
  labels?: string[];
}

export interface GhPrDetails {
  title: string;
  body: string;
  author: string | null;
  baseRefName: string;
  headRefName: string;
  headRefOid: string;
  /** The head branch is in a fork. False means the author could push to the repository itself. */
  isCrossRepository?: boolean;
  files: { path: string; additions: number; deletions: number }[];
  commits: { messageHeadline: string }[];
}

/** One search hit with only what tells whether the PR changed. */
export interface GhPrStub {
  nodeId: string;
  repo: string;
  number: number;
  isDraft: boolean;
  updatedAt: number;
  headSha: string;
  authorLogin: string | null;
  isBot: boolean;
}

export interface PrChecks {
  headSha: string | null;
  state: 'pass' | 'fail' | 'pending' | 'none';
  failing: { name: string; url: string | null; runId: string | null }[];
}

export interface GhComment {
  id: string;
  createdAt: number;
  author: string | null;
  /** Authored by a Bot account (CodeRabbit, Cursor, Dependabot…). */
  isBot?: boolean;
}

export interface GhPrActivity {
  state: 'OPEN' | 'MERGED' | 'CLOSED';
  reviews: { id: string; state: string; submittedAt: number; author: string | null; isBot?: boolean }[];
  /** Issue comments and inline review comments together. */
  comments: GhComment[];
  issueCommentCount: number;
  reviewCommentCount: number;
}

export interface ReviewRequestInfo {
  /** A request naming me (not only a team I'm in). */
  direct: boolean;
  team: string | null;
  actor: string | null;
  actorIsBot: boolean;
}
