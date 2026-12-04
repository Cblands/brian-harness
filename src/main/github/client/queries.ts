/**
 * One GraphQL search returns everything the PRs view needs (review decision, CI rollup,
 * head SHA, size, mergeability); `gh search prs --json` can't return those fields, and a
 * `gh pr view` per PR would cost one call per PR per poll. Page size adapts: GitHub's
 * search with CI rollups can exceed its ~10 s timeout (HTTP 502) at 100 per page.
 */
export const SEARCH_QUERY = `query($q: String!, $after: String, $first: Int!) {
  search(type: ISSUE, query: $q, first: $first, after: $after) {
    pageInfo { hasNextPage endCursor }
    nodes { ... on PullRequest {
      id number title url isDraft createdAt updatedAt reviewDecision mergeable mergeStateStatus
      additions deletions changedFiles headRefName baseRefName headRefOid
      repository { nameWithOwner viewerDefaultMergeMethod }
      author { __typename login }
      labels(first: 20) { nodes { name } }
      commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }
    } }
  }
}`;

/** The PR fields every search returns: the poll decides from these which PRs need full details. */
export const LIGHT_SEARCH_QUERY = `query($q: String!, $after: String, $first: Int!) {
  search(type: ISSUE, query: $q, first: $first, after: $after) {
    pageInfo { hasNextPage endCursor }
    nodes { ... on PullRequest { id number isDraft updatedAt headRefOid repository { nameWithOwner } author { __typename login } } }
  }
}`;

/** Full details (the search's heavy fields) for PRs by node id. */
export const PR_DETAILS_QUERY = `query($ids: [ID!]!) {
  nodes(ids: $ids) { ... on PullRequest {
    id number title url isDraft createdAt updatedAt reviewDecision mergeable mergeStateStatus
    additions deletions changedFiles headRefName baseRefName headRefOid
    repository { nameWithOwner viewerDefaultMergeMethod }
    author { __typename login }
    labels(first: 20) { nodes { name } }
    commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }
  } }
}`;

export const ACTIVITY_QUERY = `query($ids: [ID!]!) {
  nodes(ids: $ids) { ... on PullRequest {
    id state merged
    reviews(last: 30) { nodes { id state submittedAt author { __typename login } } }
    comments(last: 30) { totalCount nodes { id createdAt author { __typename login } } }
    reviewThreads(last: 30) { nodes { comments(last: 20) { nodes { id createdAt author { __typename login } } } } }
  } }
}`;

export const REVIEWERS_QUERY = `query($id: ID!) {
  node(id: $id) { ... on PullRequest {
    reviewDecision
    latestOpinionatedReviews(first: 50, writersOnly: true) { nodes { state submittedAt url author { __typename login } } }
    reviewRequests(first: 50) { nodes { requestedReviewer { __typename ... on User { login } ... on Bot { login } ... on Mannequin { login } ... on Team { slug organization { login } } } } }
  } }
}`;

export const REQUEST_QUERY = `query($ids: [ID!]!) {
  nodes(ids: $ids) { ... on PullRequest { id timelineItems(itemTypes: [REVIEW_REQUESTED_EVENT], last: 20) { nodes {
    ... on ReviewRequestedEvent { createdAt actor { __typename login } requestedReviewer { __typename ... on User { login } ... on Team { slug } } }
  } } } }
}`;

export const THREAD_COUNT_QUERY = `query($ids: [ID!]!) {
  nodes(ids: $ids) { ... on PullRequest { id reviewThreads(first: 100) { nodes { isResolved } } } }
}`;

export const THREADS_QUERY = `query($id: ID!) {
  node(id: $id) { ... on PullRequest {
    reviewThreads(first: 100) { nodes {
      id isResolved isOutdated path line originalLine
      comments(first: 50) { nodes { author { login } body createdAt url diffHunk } }
    } }
  } }
}`;

export const PR_THREADS_QUERY = `query($id: ID!) {
  node(id: $id) { ... on PullRequest {
    headRefOid state
    reviewThreads(first: 100) { nodes {
      id isResolved isOutdated path line originalLine
      comments(first: 50) { nodes { author { login } body createdAt url diffHunk } }
    } }
  } }
}`;

export const REPLY_MUTATION = `mutation($threadId: ID!, $body: String!) {
  addPullRequestReviewThreadReply(input: { pullRequestReviewThreadId: $threadId, body: $body }) { comment { url } }
}`;

export const RESOLVE_MUTATION = `mutation($threadId: ID!) {
  resolveReviewThread(input: { threadId: $threadId }) { thread { isResolved } }
}`;

/** Default branch and archived flag of several repos ("owner/name") in one query, by alias. */
export function repoInfosQuery(slugs: string[]): string {
  return `query { ${slugs
    .map((s, j) => {
      const [owner, name] = s.split('/');
      return `r${j}: repository(owner: "${owner}", name: "${name}") { nameWithOwner isArchived defaultBranchRef { name } }`;
    })
    .join(' ')} }`;
}
