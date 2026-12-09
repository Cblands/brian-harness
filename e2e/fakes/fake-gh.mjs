#!/usr/bin/env node
// Scripted stand-in for the GitHub CLI, used by the smoke suite via BRIAN_GH_BIN.
// Reads the world from the JSON file in BRIAN_FAKE_GH_STATE (the suite edits it
// between polls) and answers only the gh calls Brian makes.
import { readFileSync, writeFileSync } from 'node:fs';

const state = JSON.parse(readFileSync(process.env.BRIAN_FAKE_GH_STATE, 'utf8'));
const args = process.argv.slice(2);
const field = (name) => {
  const vals = [];
  for (let i = 0; i < args.length; i++)
    if ((args[i] === '-f' || args[i] === '-F') && args[i + 1]?.startsWith(`${name}=`)) vals.push(args[i + 1].slice(name.length + 1));
  return vals;
};
const out = (v) => process.stdout.write(typeof v === 'string' ? v : JSON.stringify(v));
const persist = () => writeFileSync(process.env.BRIAN_FAKE_GH_STATE, JSON.stringify(state));
const threadsOf = (id) => state.threads?.[id] ?? [];
const findThread = (tid) =>
  Object.values(state.threads ?? {})
    .flat()
    .find((t) => t.id === tid);

if (args[0] === '--version') out('gh version 9.9.9 (fake gh for smoke tests)\n');
else if (args[0] === 'api' && args[1] === 'user' && args.includes('--jq')) out(`${state.login}\n`);
else if (args[0] === 'api' && args[1] === 'user/teams') out(state.teams.map((t) => `${t}\n`).join(''));
else if (args[0] === 'api' && /^orgs\/[^/]+\/teams\/[^/]+\/members$/.test(args[1])) {
  const [, org, , slug] = args[1].split('/');
  out((state.members?.[`${org}/${slug}`] ?? []).map((m) => `${m}\n`).join(''));
} else if (args[0] === 'api' && args[1] === 'graphql') {
  const query = field('query')[0] ?? '';
  if (query.includes('addPullRequestReviewThreadReply')) {
    const threadId = field('threadId')[0];
    const body = field('body')[0];
    const t = findThread(threadId);
    if (!t) out({ errors: [{ message: 'Could not resolve to a node' }] });
    else {
      (state.mutations ??= []).push({ kind: 'reply', threadId, body });
      t.comments.nodes.push({ author: { login: state.login }, body, createdAt: new Date().toISOString(), url: `${threadId}-reply`, diffHunk: null });
      persist();
      out({ data: { addPullRequestReviewThreadReply: { comment: { url: `https://github.com/acme/web/pull/1#discussion_${threadId}` } } } });
    }
  } else if (query.includes('resolveReviewThread')) {
    const threadId = field('threadId')[0];
    const t = findThread(threadId);
    if (t) {
      t.isResolved = true;
      (state.mutations ??= []).push({ kind: 'resolve', threadId });
      persist();
    }
    out({ data: { resolveReviewThread: { thread: { isResolved: !!t } } } });
  } else if (query.includes('latestOpinionatedReviews')) {
    // Reviewers behind the review chip: state.reviewers[nodeId] = { decision, reviews: [...], requests: [...] }.
    const r = state.reviewers?.[field('id')[0]] ?? {};
    out({
      data: { node: { reviewDecision: r.decision ?? null, latestOpinionatedReviews: { nodes: r.reviews ?? [] }, reviewRequests: { nodes: r.requests ?? [] } } },
    });
  } else if (query.includes('timelineItems')) {
    // Who requested my review: state.requestEvents[nodeId] = [{ actor, requestedReviewer }].
    const ids = field('ids[]');
    out({ data: { nodes: ids.map((id) => ({ id, timelineItems: { nodes: state.requestEvents?.[id] ?? [] } })) } });
  } else if (query.includes('node(id:')) {
    // Review follow-up also asks for the head (state.heads[nodeId], default sha1) and state.
    const id = field('id')[0];
    out({ data: { node: { headRefOid: state.heads?.[id] ?? 'sha1', state: state.prStates?.[id] ?? 'OPEN', reviewThreads: { nodes: threadsOf(id) } } } });
  } else if (query.includes('nodes(ids') && query.includes('statusCheckRollup')) {
    // PR details by node id (the poll fetches them only for new or changed PRs).
    const ids = field('ids[]');
    const byId = new Map(state.prs.map((pr) => [pr.id, pr]));
    out({
      data: {
        nodes: ids.map((id) => {
          const pr = byId.get(id);
          return pr ? { ...pr, author: { __typename: pr.author.bot ? 'Bot' : 'User', login: pr.author.login } } : null;
        }),
      },
    });
  } else if (query.includes('nodes(ids') && !query.includes('reviews(last')) {
    const ids = field('ids[]');
    out({ data: { nodes: ids.map((id) => ({ id, reviewThreads: { nodes: threadsOf(id).map((t) => ({ isResolved: t.isResolved })) } })) } });
  } else if (query.includes('nodes(ids')) {
    const ids = field('ids[]');
    out({ data: { nodes: ids.map((id) => state.activity[id] ?? null) } });
  } else {
    // Slow searches on demand, so a check can act while a poll is still running.
    if (state.searchDelayMs) await new Promise((r) => setTimeout(r, state.searchDelayMs));
    if (state.searchFail) {
      process.stderr.write(`${state.searchFail}\n`);
      process.exit(1);
    }
    const q = field('q')[0] ?? '';
    const authors = [...q.matchAll(/author:(\S+)/g)].map((m) => m[1].toLowerCase());
    const match = (pr) =>
      authors.includes(pr.author.login.toLowerCase()) ||
      (q.includes(`review-requested:${state.login}`) && (state.requested ?? []).includes(pr.id)) ||
      state.teams.some((t) => q.includes(`team-review-requested:${t}`) && pr.author.login !== state.login);
    const withType = (pr) => ({ ...pr, author: { __typename: pr.author.bot ? 'Bot' : 'User', login: pr.author.login } });
    out({ data: { search: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: state.prs.filter(match).map(withType) } } });
  }
} else if (args[0] === 'api' && /^repos\/[^/]+\/[^/]+\/compare\//.test(args[1] ?? '')) {
  // Files changed between two commits: state.compare['base...head'] = { files: [{ filename, changes }] }.
  out(state.compare?.[args[1].split('/compare/')[1]] ?? { files: [] });
} else if (args[0] === 'pr' && args[1] === 'view' && args.includes('headRefOid,statusCheckRollup')) {
  // Checks for the pipeline's CI watch: state.checks[url] = { headRefOid, statusCheckRollup }.
  out(state.checks?.[args[2]] ?? { headRefOid: 'sha1', statusCheckRollup: [] });
} else if (args[0] === 'issue' && args[1] === 'view') {
  // gh issue view N --repo R --json …: state.issues = [{ repo, number, title, body, state, url, … }].
  // As on GitHub, the number of a pull request answers too, with a /pull/ link.
  const repo = args[args.indexOf('--repo') + 1];
  const issue = (state.issues ?? []).find((i) => i.repo === repo && String(i.number) === args[2]);
  if (!issue) {
    process.stderr.write(`GraphQL: Could not resolve to an issue or pull request with the number of ${args[2]}. (repository.issue)\n`);
    process.exit(1);
  }
  out(issue);
} else if (args[0] === 'search' && args[1] === 'issues') {
  // gh search issues --assignee @me --state open --repo R…: the open ones assigned to state.login in those repositories.
  const repos = args.flatMap((a, i) => (a === '--repo' ? [args[i + 1]] : []));
  out(
    (state.issues ?? [])
      .filter((i) => repos.includes(i.repo) && i.state === 'OPEN' && (i.assignees ?? []).some((a) => a.login === state.login))
      .map((i) => ({ ...i, repository: { nameWithOwner: i.repo }, isPullRequest: i.url.includes('/pull/') })),
  );
} else if (args[0] === 'pr' && args[1] === 'create') {
  // gh pr create --repo R --base B --head H --title T --body-file - [--draft]: recorded in state.createdPrs.
  const opt = (name) => args[args.indexOf(name) + 1];
  const body = args.includes('--body-file') && opt('--body-file') === '-' ? readFileSync(0, 'utf8') : (opt('--body') ?? '');
  const repo = opt('--repo');
  const number = 100 + (state.createdPrs ?? []).length + 1;
  (state.createdPrs ??= []).push({ repo, base: opt('--base'), head: opt('--head'), title: opt('--title'), body, draft: args.includes('--draft'), number });
  persist();
  out(`https://github.com/${repo}/pull/${number}\n`);
} else if (args[0] === 'repo' && args[1] === 'view') {
  out(`${state.defaultBranches?.[args[2]] ?? 'main'}\n`);
} else if (args[0] === 'run' && args[1] === 'view' && args.includes('--log-failed')) {
  out(state.runLogs?.[args[2]] ?? `fake log for run ${args[2]}\n`);
} else if (args[0] === 'pr' && args[1] === 'view' && state.details?.[args[2]]) {
  out(state.details[args[2]]);
} else if (args[0] === 'pr' && args[1] === 'view') {
  out({
    title: 'Change 1',
    body: 'Adds payments.',
    author: { login: state.login },
    baseRefName: 'main',
    headRefName: 'feat',
    headRefOid: 'sha1',
    files: [{ path: 'src/pay.go', additions: 10, deletions: 2 }],
    commits: [{ messageHeadline: 'Add payments' }],
  });
} else if (args[0] === 'api' && args.includes('POST') && /^repos\/[^/]+\/[^/]+\/pulls\/\d+\/reviews$/.test(args.find((a) => a.startsWith('repos/')) ?? '')) {
  const path = args.find((a) => a.startsWith('repos/'));
  const payload = JSON.parse(readFileSync(0, 'utf8'));
  const bad = (payload.comments ?? []).find((c) => c.line !== undefined && !(state.diffLines?.[c.path] ?? []).includes(c.line));
  if (bad) {
    process.stderr.write(`gh: Unprocessable Entity (HTTP 422): Line could not be resolved (${bad.path}:${bad.line})\n`);
    process.exit(1);
  }
  (state.mutations ??= []).push({ kind: 'review', path, payload });
  // Each posted comment becomes a review thread (as GitHub does), for review follow-up.
  const [, owner, name, , num] = path.split('/');
  const pr = state.prs.find((p) => p.url === `https://github.com/${owner}/${name}/pull/${num}`);
  if (pr && (payload.comments ?? []).length) {
    const list = ((state.threads ??= {})[pr.id] ??= []);
    for (const c of payload.comments) {
      const tid = `PRRT_${pr.id}_${list.length + 1}`;
      list.push({
        id: tid,
        isResolved: false,
        isOutdated: false,
        path: c.path,
        line: c.line ?? null,
        originalLine: c.line ?? null,
        comments: { nodes: [{ author: { login: state.login }, body: c.body, createdAt: new Date().toISOString(), url: `${tid}-1`, diffHunk: null }] },
      });
    }
  }
  persist();
  const number = path.split('/').pop() === 'reviews' ? path.split('/').at(-2) : '';
  out({
    id: 99,
    state: payload.event ? 'SUBMITTED' : 'PENDING',
    html_url: `https://github.com/${path.split('/')[1]}/${path.split('/')[2]}/pull/${number}#pullrequestreview-99`,
  });
} else if (args[0] === 'pr' && (args[1] === 'merge' || args[1] === 'close')) {
  const pr = state.prs.find((x) => x.url === args[2]);
  if (!pr) {
    process.stderr.write(`GraphQL: Could not resolve to a PullRequest (${args[2]})\n`);
    process.exit(1);
  }
  const merged = args[1] === 'merge';
  // Like GitHub: a merge pinned to a head commit is refused once the PR has another head.
  const pinned = merged && args.includes('--match-head-commit') ? args[args.indexOf('--match-head-commit') + 1] : null;
  if (pinned && pinned !== pr.headRefOid) {
    process.stderr.write('GraphQL: Head branch was modified. Review and try the merge again. (mergePullRequest)\n');
    process.exit(1);
  }
  (state.mutations ??= []).push({ kind: args[1], url: pr.url, ...(merged ? { flag: args[3], head: pinned } : {}) });
  state.prs = state.prs.filter((x) => x !== pr);
  state.activity[pr.id] = {
    ...(state.activity[pr.id] ?? { reviews: { nodes: [] }, comments: { totalCount: 0, nodes: [] }, reviewThreads: { nodes: [] } }),
    id: pr.id,
    state: merged ? 'MERGED' : 'CLOSED',
    merged,
  };
  persist();
} else if (args[0] === 'pr' && args[1] === 'diff' && (state.failDiff ?? []).includes(args[2])) {
  process.stderr.write('could not find pull request diff: HTTP 406: Sorry, the diff exceeded the maximum number of lines (20000)\n');
  process.exit(1);
} else if (args[0] === 'pr' && args[1] === 'diff' && state.diffs?.[args[2]]) {
  out(state.diffs[args[2]]);
} else if (args[0] === 'pr' && args[1] === 'diff') {
  out('diff --git a/src/pay.go b/src/pay.go\n--- a/src/pay.go\n+++ b/src/pay.go\n@@ -1,2 +1,3 @@\n+if p == nil { return }\n');
} else {
  process.stderr.write(`fake gh: unsupported command: ${args.join(' ')}\n`);
  process.exit(1);
}
