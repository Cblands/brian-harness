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
