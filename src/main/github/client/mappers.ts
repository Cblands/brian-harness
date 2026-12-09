import type { Issue, IssueStub } from '@shared/issues';
import type { CiState, PrReviewer, PrReviewers, ReviewDecision, ReviewThread } from '@shared/types';
import type { GhPrActivity, GhPrStub, GhSearchPr, PrChecks, ReviewRequestInfo } from './types';

export interface RawCheck {
  __typename?: string;
  name?: string;
  context?: string;
  status?: string;
  conclusion?: string | null;
  state?: string;
  detailsUrl?: string | null;
  targetUrl?: string | null;
}

const FAILED = new Set(['FAILURE', 'TIMED_OUT', 'CANCELLED', 'ACTION_REQUIRED', 'STARTUP_FAILURE', 'ERROR']);

/** Rolls up check runs and commit statuses the way GitHub's PR page does. */
export function checksOf(headSha: string | null, checks: RawCheck[]): PrChecks {
  let pending = false;
  const failing: PrChecks['failing'] = [];
  for (const c of checks) {
    const url = c.detailsUrl ?? c.targetUrl ?? null;
    if (c.__typename === 'StatusContext' || (c.state && !c.status)) {
      const s = (c.state ?? '').toUpperCase();
      if (s === 'PENDING' || s === 'EXPECTED') pending = true;
      else if (FAILED.has(s)) failing.push({ name: c.context ?? 'status', url, runId: null });
      continue;
    }
    if ((c.status ?? '').toUpperCase() !== 'COMPLETED') pending = true;
    else if (FAILED.has((c.conclusion ?? '').toUpperCase()))
      failing.push({ name: c.name ?? 'check', url, runId: /\/actions\/runs\/(\d+)/.exec(url ?? '')?.[1] ?? null });
  }
  return { headSha, state: pending ? 'pending' : failing.length ? 'fail' : checks.length ? 'pass' : 'none', failing };
}

export interface RawPr {
  id: string;
  mergeable: string | null;
  mergeStateStatus: string | null;
  number: number;
  title: string;
  url: string;
  isDraft: boolean;
  createdAt: string;
  updatedAt: string;
  reviewDecision: string | null;
  additions: number;
  deletions: number;
  changedFiles: number;
  headRefName: string;
  baseRefName: string;
  headRefOid: string;
  repository: { nameWithOwner: string; viewerDefaultMergeMethod?: string | null };
  author: { __typename?: string; login: string } | null;
  labels?: { nodes: { name: string }[] } | null;
  commits: { nodes: { commit: { statusCheckRollup: { state: string } | null } }[] };
}

export function ciStateOf(rollup: string | null | undefined): CiState {
  if (!rollup) return null;
  if (rollup === 'SUCCESS') return 'pass';
  if (rollup === 'FAILURE' || rollup === 'ERROR') return 'fail';
  return 'pending'; // PENDING, EXPECTED
}

export interface RawStub {
  id: string;
  number: number;
  isDraft: boolean;
  updatedAt: string;
  headRefOid: string;
  repository: { nameWithOwner: string };
  author: { __typename?: string; login: string } | null;
}

export function toStub(n: RawStub): GhPrStub {
  return {
    nodeId: n.id,
    repo: n.repository.nameWithOwner,
    number: n.number,
    isDraft: n.isDraft,
    updatedAt: Date.parse(n.updatedAt),
    headSha: n.headRefOid,
    authorLogin: n.author?.login ?? null,
    isBot: n.author?.__typename === 'Bot',
  };
}

export function toSearchPr(n: RawPr): GhSearchPr {
  return {
    nodeId: n.id,
    isBot: n.author?.__typename === 'Bot',
    mergeable: n.mergeable ?? null,
    mergeState: n.mergeStateStatus ?? null,
    mergeMethod: n.repository.viewerDefaultMergeMethod ?? null,
    repo: n.repository.nameWithOwner,
    number: n.number,
    title: n.title,
    url: n.url,
    authorLogin: n.author?.login ?? null,
    isDraft: n.isDraft,
    createdAt: Date.parse(n.createdAt),
    updatedAt: Date.parse(n.updatedAt),
    reviewDecision: (n.reviewDecision as ReviewDecision) ?? null,
    ciState: ciStateOf(n.commits.nodes[0]?.commit.statusCheckRollup?.state),
    additions: n.additions,
    deletions: n.deletions,
    changedFiles: n.changedFiles,
    headRef: n.headRefName,
    baseRef: n.baseRefName,
    headSha: n.headRefOid,
    labels: (n.labels?.nodes ?? []).map((l) => l.name),
  };
}

export interface RawActivity {
  id: string;
  state: 'OPEN' | 'MERGED' | 'CLOSED';
  merged: boolean;
  reviews?: { nodes: { id: string; state: string; submittedAt: string | null; author: RawActor | null }[] };
  comments?: { totalCount: number; nodes: { id: string; createdAt: string; author: RawActor | null }[] };
  reviewThreads?: { nodes: { comments: { nodes: { id: string; createdAt: string; author: RawActor | null }[] } }[] };
}

export interface RawActor {
  __typename?: string;
  login: string;
}

/** Bot accounts (same rule as the PR list): GitHub's Bot type, or the "[bot]" login suffix. */
export function isBotActor(a: RawActor | null | undefined): boolean {
  return !!a && (a.__typename === 'Bot' || /\[bot\]$/i.test(a.login));
}

export function toActivity(n: RawActivity): GhPrActivity {
  const comment = (c: { id: string; createdAt: string; author: RawActor | null }) => ({
    id: c.id,
    createdAt: Date.parse(c.createdAt),
    author: c.author?.login ?? null,
    isBot: isBotActor(c.author),
  });
  const issue = (n.comments?.nodes ?? []).map(comment);
  const inline = (n.reviewThreads?.nodes ?? []).flatMap((t) => t.comments.nodes.map(comment));
  return {
    state: n.merged ? 'MERGED' : n.state,
    reviews: (n.reviews?.nodes ?? [])
      .filter((r) => r.submittedAt)
      .map((r) => ({ id: r.id, state: r.state, submittedAt: Date.parse(r.submittedAt!), author: r.author?.login ?? null, isBot: isBotActor(r.author) })),
    comments: [...issue, ...inline].sort((a, b) => a.createdAt - b.createdAt),
    issueCommentCount: n.comments?.totalCount ?? issue.length,
    reviewCommentCount: inline.length,
  };
}

export interface RawReviewers {
  reviewDecision?: PrReviewers['decision'];
  latestOpinionatedReviews?: { nodes: ({ state: string; submittedAt: string | null; url: string | null; author: RawActor | null } | null)[] };
  reviewRequests?: { nodes: ({ requestedReviewer: { __typename: string; login?: string; slug?: string; organization?: { login: string } } | null } | null)[] };
}

export function toReviewers(n: RawReviewers | null): PrReviewers {
  const out: PrReviewers = { decision: n?.reviewDecision ?? null, approved: [], changesRequested: [], dismissed: [], requested: [] };
  for (const r of n?.latestOpinionatedReviews?.nodes ?? []) {
    if (!r?.author) continue;
    const who = { login: r.author.login, isBot: isBotActor(r.author), at: r.submittedAt ? Date.parse(r.submittedAt) : null, url: r.url ?? null };
    if (r.state === 'APPROVED') out.approved.push(who);
    else if (r.state === 'CHANGES_REQUESTED') out.changesRequested.push(who);
    else if (r.state === 'DISMISSED') out.dismissed.push(who);
  }
  for (const q of n?.reviewRequests?.nodes ?? []) {
    const rr = q?.requestedReviewer;
    if (!rr) continue;
    if (rr.__typename === 'Team' && rr.slug) out.requested.push({ name: rr.organization ? `${rr.organization.login}/${rr.slug}` : rr.slug, team: true });
    else if (rr.login) out.requested.push({ name: rr.login, team: false });
  }
  const newest = (a: PrReviewer, b: PrReviewer) => (b.at ?? 0) - (a.at ?? 0);
  out.approved.sort(newest);
  out.changesRequested.sort(newest);
  return out;
}

export interface RawRequest {
  createdAt?: string;
  actor?: RawActor | null;
  requestedReviewer?: { __typename: string; login?: string; slug?: string } | null;
}

/**
 * Who asked `login` to review, from a PR's review-request events: the latest request naming them,
 * else the latest one. Null without any request in the history.
 */
export function toRequestInfo(nodes: RawRequest[] | undefined, login: string): ReviewRequestInfo | null {
  const events = (nodes ?? []).filter((e) => e.requestedReviewer);
  if (!events.length) return null;
  const toMe = [...events]
    .reverse()
    .find((e) => e.requestedReviewer?.__typename === 'User' && e.requestedReviewer.login?.toLowerCase() === login.toLowerCase());
  const latest = toMe ?? events[events.length - 1];
  return {
    direct: !!toMe,
    team: !toMe && latest?.requestedReviewer?.__typename === 'Team' ? (latest.requestedReviewer.slug ?? null) : null,
    actor: latest?.actor?.login ?? null,
    actorIsBot: isBotActor(latest?.actor),
  };
}

export interface RawThread {
  id: string;
  isResolved: boolean;
  isOutdated: boolean;
  path: string | null;
  line: number | null;
  originalLine: number | null;
  comments: { nodes: { author: { login: string } | null; body: string; createdAt: string; url: string | null; diffHunk: string | null }[] };
}

const threadBody = (t: RawThread) => ({
  path: t.path ?? null,
  line: t.line ?? t.originalLine ?? null,
  isOutdated: t.isOutdated,
  diffHunk: t.comments.nodes[0]?.diffHunk ?? null,
  comments: t.comments.nodes.map((c) => ({ author: c.author?.login ?? null, body: c.body, createdAt: Date.parse(c.createdAt), url: c.url ?? null })),
});

export function toThread(t: RawThread): ReviewThread {
  return { id: t.id, ...threadBody(t) };
}

export function toThreadWithState(t: RawThread): ReviewThread & { isResolved: boolean } {
  return { id: t.id, isResolved: t.isResolved, ...threadBody(t) };
}

export interface RawIssue {
  number: number;
  title: string;
  body?: string | null;
  state: string;
  url: string;
  author?: { login?: string | null } | null;
  labels?: { name: string }[] | null;
  assignees?: { login: string }[] | null;
  comments?: { author?: { login?: string | null } | null; body?: string | null; createdAt?: string | null }[] | null;
  createdAt: string;
  updatedAt: string;
}

export interface RawIssueStub {
  number: number;
  title: string;
  url: string;
  repository: { nameWithOwner: string };
  author?: { login?: string | null } | null;
  labels?: { name: string }[] | null;
  updatedAt: string;
  isPullRequest?: boolean;
}

const time = (s: string | null | undefined): number => (s ? Date.parse(s) || 0 : 0);

export function toIssue(repo: string, r: RawIssue): Issue {
  return {
    repo,
    number: r.number,
    title: r.title,
    body: r.body ?? '',
    state: r.state.toUpperCase() === 'OPEN' ? 'open' : 'closed',
    url: r.url,
    author: r.author?.login ?? null,
    labels: (r.labels ?? []).map((l) => l.name),
    assignees: (r.assignees ?? []).map((a) => a.login),
    comments: (r.comments ?? []).map((c) => ({ author: c.author?.login ?? null, body: c.body ?? '', createdAt: time(c.createdAt) })),
    createdAt: time(r.createdAt),
    updatedAt: time(r.updatedAt),
  };
}

export function toIssueStub(r: RawIssueStub): IssueStub {
  return {
    repo: r.repository.nameWithOwner,
    number: r.number,
    title: r.title,
    url: r.url,
    author: r.author?.login ?? null,
    labels: (r.labels ?? []).map((l) => l.name),
    updatedAt: time(r.updatedAt),
  };
}
