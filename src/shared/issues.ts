import type { ActionProposal } from './types';

/** One comment on an issue, as GitHub returned it. Text from outside. */
export interface IssueComment {
  author: string | null;
  body: string;
  createdAt: number;
}

/** A GitHub issue as read: every text field is something a stranger may have written. */
export interface Issue {
  /** `owner/name`. */
  repo: string;
  number: number;
  title: string;
  body: string;
  state: 'open' | 'closed';
  url: string;
  author: string | null;
  labels: string[];
  assignees: string[];
  comments: IssueComment[];
  createdAt: number;
  updatedAt: number;
}

/** An issue in a list: enough to show a row and to ask for the rest. */
export interface IssueStub {
  repo: string;
  number: number;
  title: string;
  url: string;
  author: string | null;
  labels: string[];
  updatedAt: number;
}

const REPO = '[A-Za-z0-9-]+/[A-Za-z0-9._-]+';
const LINK = new RegExp(`^https://github\\.com/(${REPO})/issues/(\\d+)(?:[/?#].*)?$`);
const SHORT = new RegExp(`^(${REPO})#(\\d+)$`);

/** The issue a pasted link (`https://github.com/acme/web/issues/12`) or a short reference (`acme/web#12`) names. A pull request's link names none. */
export function parseIssueRef(text: string): { repo: string; number: number } | null {
  const m = LINK.exec(text.trim()) ?? SHORT.exec(text.trim());
  if (!m) return null;
  const number = Number(m[2]);
  return Number.isSafeInteger(number) && number > 0 ? { repo: m[1]!, number } : null;
}

export const issueRef = (i: { repo: string; number: number }): string => `${i.repo}#${i.number}`;

/**
 * Where a piece of issue work stands.
 * - `planning`, `implementing`: an agent is running.
 * - `planned`: the plan is ready and waits for the user's go.
 * - `no_plan`: the planner found nothing it could do, and says why.
 * - `committed`: a tested commit waits in a worktree for its pull request to be approved.
 * - `opened`: the branch is pushed and the draft pull request exists.
 * - `no_change`: the agent changed nothing.
 * - `failed`, `stopped`: ended without a commit; can be tried again.
 */
export const ISSUE_WORK_STATUSES = ['planning', 'planned', 'no_plan', 'implementing', 'committed', 'opened', 'no_change', 'failed', 'stopped'] as const;
export type IssueWorkStatus = (typeof ISSUE_WORK_STATUSES)[number];

/** What the planner proposes to do about an issue. A model wrote it from the issue's text. */
export interface IssuePlan {
  /** False when no change to this repository would settle the issue, or it cannot be told what is wanted. */
  doable: boolean;
  summary: string;
  /** The pull request's title. */
  title: string;
  /** What to change and why, in Markdown: the task the implementing agent is given. */
  description: string;
  files: string[];
  /** How the change is to be checked. */
  tests: string;
  /** What the planner would ask the reporter, when the issue does not say enough. */
  question: string | null;
}

export interface IssueWork {
  id: string;
  repo: string;
  number: number;
  /** The issue as it was read when this work started. */
  issue: Issue;
  status: IssueWorkStatus;
  trigger: 'manual' | 'auto';
  accountId: string | null;
  modelId: string | null;
  plan: IssuePlan | null;
  planNoteId: string | null;
  reportNoteId: string | null;
  /** The branch the pull request goes into. */
  base: string | null;
  /** The branch the commit is pushed to. */
  branch: string | null;
  commit: string | null;
  prUrl: string | null;
  processId: string | null;
  errorText: string | null;
  costUsd: number;
  createdAt: number;
  updatedAt: number;
}

/** One piece of work as its page shows it. */
export interface IssueWorkDetail {
  work: IssueWork;
  /** The proposal to open its pull request, while that waits for a decision. */
  proposal: ActionProposal | null;
}

export interface IssueWorkSettings {
  /** A Claude Code or Codex subscription account (null = the first Claude Code one). */
  accountId: string | null;
  /** Null = the account's own default model. */
  modelId: string | null;
  /** Make the change straight after a plan that says it can be done, without waiting for a click. */
  implementAfterPlan: boolean;
}

/** Work an agent is running on right now. */
export const issueWorkRunning = (w: Pick<IssueWork, 'status'>): boolean => w.status === 'planning' || w.status === 'implementing';

/** The branch a change for an issue is pushed to: `issue/12-totals-are-wrong-ab12cd`. The tail keeps two attempts apart. */
export function issueBranchName(number: number, title: string, workId: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40)
    .replace(/-$/, '');
  return `issue/${number}-${slug ? `${slug}-` : ''}${workId.slice(-6).toLowerCase()}`;
}
