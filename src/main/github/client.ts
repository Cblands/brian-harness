import type { Issue, IssueStub } from '@shared/issues';
import type { ReviewThread, PrReviewers } from '@shared/types';
import { mapLimit } from '../lib/mapLimit';
import { GhError, runGh, type Exec, type GhExecOpts } from './client/exec';
import {
  checksOf,
  toActivity,
  toIssue,
  toIssueStub,
  toRequestInfo,
  toReviewers,
  toSearchPr,
  toStub,
  toThread,
  toThreadWithState,
  type RawActivity,
  type RawCheck,
  type RawIssue,
  type RawIssueStub,
  type RawPr,
  type RawRequest,
  type RawReviewers,
  type RawStub,
  type RawThread,
} from './client/mappers';
import {
  ACTIVITY_QUERY,
  LIGHT_SEARCH_QUERY,
  PR_DETAILS_QUERY,
  PR_THREADS_QUERY,
  REPLY_MUTATION,
  REQUEST_QUERY,
  RESOLVE_MUTATION,
  REVIEWERS_QUERY,
  SEARCH_QUERY,
  THREADS_QUERY,
  THREAD_COUNT_QUERY,
  repoInfosQuery,
} from './client/queries';
import type { GhPrActivity, GhPrDetails, GhPrStub, GhReviewPayload, GhSearchPr, PrChecks, ReviewRequestInfo } from './client/types';

// The pieces live in ./client/ (running gh and its errors, GraphQL queries, API-node mappers, types); importers use this file.
export { mapLimit };
export { GhError, describeGhCall, ghFailureMessage } from './client/exec';
export { checksOf, ciStateOf } from './client/mappers';
export type { GhPrActivity, GhPrDetails, GhPrStub, GhReviewPayload, GhSearchPr, PrChecks, ReviewRequestInfo } from './client/types';

/** `gh` as a subprocess, using the user's own gh login (no tokens stored by Brian). */
export class GhClient {
  constructor(
    private readonly shellPath: () => Promise<string>,
    /** Injected in tests. */
    private readonly execImpl?: Exec,
  ) {}

  /** GitHub's GraphQL endpoint throws occasional 502/503/504s; retry those once. */
  private async exec(args: string[], opts: GhExecOpts = {}): Promise<string> {
    try {
      return await this.execOnce(args, opts);
    } catch (e) {
      if (e instanceof GhError && e.kind === 'other' && /HTTP 50[234]/.test(e.message)) {
        await new Promise((r) => setTimeout(r, 1500));
        return this.execOnce(args, opts);
      }
      throw e;
    }
  }

  private async execOnce(args: string[], opts: GhExecOpts = {}): Promise<string> {
    if (this.execImpl) return this.execImpl(args, opts);
    return runGh(() => this.shellPath(), args, opts);
  }

  /** Logged-in login, or a GhError (missing / auth). */
  async login(): Promise<string> {
    return (await this.exec(['api', 'user', '--jq', '.login'])).trim();
  }

  /** Current page size; shrinks on GitHub timeouts and stays shrunk for later polls. */
  private pageSize = 20;

  async searchPrs(query: string, max = 500): Promise<GhSearchPr[]> {
    const out: GhSearchPr[] = [];
    let after: string | null = null;
    while (out.length < max) {
      const args = ['api', 'graphql', '-f', `query=${SEARCH_QUERY}`, '-f', `q=${query}`, '-F', `first=${this.pageSize}`];
      if (after) args.push('-f', `after=${after}`);
      let raw: string;
      try {
        raw = await this.exec(args);
      } catch (e) {
        // GitHub's search with CI rollups can time out (5xx, an HTML error page, or no answer):
        // retry the page smaller.
        if (e instanceof GhError && e.kind === 'other' && /HTTP 50[234]|invalid character '<'|didn't answer within/.test(e.message) && this.pageSize > 10) {
          this.pageSize = Math.max(10, Math.floor(this.pageSize / 2));
          continue; // retry this page smaller
        }
        throw e;
      }
      const json = JSON.parse(raw) as {
        data?: { search?: { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: RawPr[] } };
        errors?: { message: string }[];
      };
      if (json.errors?.length) throw new GhError('other', json.errors.map((e) => e.message).join('; '));
      const s = json.data?.search;
      if (!s) break;
      for (const n of s.nodes) if (n && typeof n.number === 'number') out.push(toSearchPr(n));
      if (!s.pageInfo.hasNextPage || !s.pageInfo.endCursor) break;
      after = s.pageInfo.endCursor;
    }
    return out.slice(0, max);
  }

  /** A search's PRs, light fields only, 100 per page (no CI rollups, so pages don't time out). */
  async searchPrStubs(query: string, max = 1000): Promise<GhPrStub[]> {
    const out: GhPrStub[] = [];
    let after: string | null = null;
    while (out.length < max) {
      const args = ['api', 'graphql', '-f', `query=${LIGHT_SEARCH_QUERY}`, '-f', `q=${query}`, '-F', 'first=100'];
      if (after) args.push('-f', `after=${after}`);
      const json = JSON.parse(await this.exec(args)) as {
        data?: { search?: { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: (RawStub | Record<string, never>)[] } };
        errors?: { message: string }[];
      };
      if (json.errors?.length) throw new GhError('other', json.errors.map((e) => e.message).join('; '));
      const s = json.data?.search;
      if (!s) break;
      for (const n of s.nodes) {
        if (!('number' in n) || typeof n.number !== 'number') continue;
        out.push(toStub(n as RawStub));
      }
      if (!s.pageInfo.hasNextPage || !s.pageInfo.endCursor) break;
      after = s.pageInfo.endCursor;
    }
    return out.slice(0, max);
  }

  /**
   * Full details for PRs by node id: batches of 20, three at a time; a batch GitHub times out on
   * is split in half and retried. PRs GitHub no longer returns are left out.
   */
  async prSnapshots(nodeIds: string[]): Promise<Map<string, GhSearchPr>> {
    const out = new Map<string, GhSearchPr>();
    const run = async (ids: string[]): Promise<void> => {
      if (!ids.length) return;
      let raw: string;
      try {
        raw = await this.exec(['api', 'graphql', '-f', `query=${PR_DETAILS_QUERY}`, ...ids.flatMap((id) => ['-f', `ids[]=${id}`])], { partialData: true });
      } catch (e) {
        if (ids.length > 1 && e instanceof GhError && e.kind === 'other' && /HTTP 50[234]|invalid character '<'|didn't answer within/.test(e.message)) {
          const mid = Math.ceil(ids.length / 2);
          await run(ids.slice(0, mid));
          await run(ids.slice(mid));
          return;
        }
        throw e;
      }
      const json = JSON.parse(raw) as { data?: { nodes: (RawPr | null)[] }; errors?: { message: string }[] };
      if (!json.data && json.errors?.length) throw new GhError('other', json.errors.map((e) => e.message).join('; '));
      for (const n of json.data?.nodes ?? []) if (n && typeof n.number === 'number') out.set(n.id, toSearchPr(n));
    };
    const batches: string[][] = [];
    for (let i = 0; i < nodeIds.length; i += 20) batches.push(nodeIds.slice(i, i + 20));
    await mapLimit(batches, 3, run);
    return out;
  }

  /**
   * Reviews and comments for a batch of PRs (my PRs whose updatedAt advanced), plus final
   * state for PRs that left the open set. One GraphQL call per 25 PRs.
   */
  async prActivity(nodeIds: string[]): Promise<Map<string, GhPrActivity>> {
    const out = new Map<string, GhPrActivity>();
    for (let i = 0; i < nodeIds.length; i += 25) {
      const ids = nodeIds.slice(i, i + 25);
      const args = ['api', 'graphql', '-f', `query=${ACTIVITY_QUERY}`, ...ids.flatMap((id) => ['-f', `ids[]=${id}`])];
      const json = JSON.parse(await this.exec(args)) as {
        data?: { nodes: (RawActivity | null)[] };
        errors?: { message: string }[];
      };
      if (!json.data && json.errors?.length) throw new GhError('other', json.errors.map((e) => e.message).join('; '));
      for (const n of json.data?.nodes ?? []) if (n && n.id) out.set(n.id, toActivity(n));
    }
    return out;
  }

  /**
   * Who approved or requested changes (latest opinionated review per reviewer with write
   * access: the reviews GitHub counts toward the decision) and who is still requested.
   */
  async prReviewers(nodeId: string): Promise<PrReviewers> {
    const json = JSON.parse(await this.exec(['api', 'graphql', '-f', `query=${REVIEWERS_QUERY}`, '-f', `id=${nodeId}`])) as {
      data?: { node: RawReviewers | null };
      errors?: { message: string }[];
    };
    if (!json.data?.node && json.errors?.length) throw new GhError('other', json.errors.map((e) => e.message).join('; '));
    return toReviewers(json.data?.node ?? null);
  }

  /**
   * Who asked me to review each PR: whether the latest request naming me was to me directly
   * (vs one of my teams) and whether a bot made it. Only called for newly requested PRs.
   */
  async reviewRequestInfo(nodeIds: string[], login: string): Promise<Map<string, ReviewRequestInfo>> {
    const out = new Map<string, ReviewRequestInfo>();
    for (let i = 0; i < nodeIds.length; i += 25) {
      const ids = nodeIds.slice(i, i + 25);
      const json = JSON.parse(await this.exec(['api', 'graphql', '-f', `query=${REQUEST_QUERY}`, ...ids.flatMap((id) => ['-f', `ids[]=${id}`])])) as {
        data?: { nodes: ({ id: string; timelineItems: { nodes: RawRequest[] } } | null)[] };
      };
      for (const n of json.data?.nodes ?? []) {
        if (!n?.id) continue;
        const info = toRequestInfo(n.timelineItems?.nodes, login);
        if (info) out.set(n.id, info); // no history: unknown (treated as direct by the caller)
      }
    }
    return out;
  }

  /**
   * Unresolved review-thread counts for many PRs. Batches of 20 via nodes(ids:); a batch that
   * hits GitHub's timeout is split in half and retried.
   */
  async unresolvedCounts(nodeIds: string[]): Promise<Map<string, number>> {
    const out = new Map<string, number>();
    const run = async (ids: string[]): Promise<void> => {
      if (!ids.length) return;
      const args = ['api', 'graphql', '-f', `query=${THREAD_COUNT_QUERY}`, ...ids.flatMap((id) => ['-f', `ids[]=${id}`])];
      let raw: string;
      try {
        raw = await this.exec(args);
      } catch (e) {
        if (ids.length > 2 && e instanceof GhError && e.kind === 'other' && /HTTP 50[234]|invalid character '<'/.test(e.message)) {
          const mid = Math.ceil(ids.length / 2);
          await run(ids.slice(0, mid));
          await run(ids.slice(mid));
          return;
        }
        throw e;
      }
      const json = JSON.parse(raw) as { data?: { nodes: ({ id: string; reviewThreads: { nodes: { isResolved: boolean }[] } } | null)[] } };
      for (const n of json.data?.nodes ?? []) if (n?.id) out.set(n.id, n.reviewThreads.nodes.filter((t) => !t.isResolved).length);
    };
    for (let i = 0; i < nodeIds.length; i += 20) await run(nodeIds.slice(i, i + 20));
    return out;
  }

  /** Unresolved review threads of one PR with their comments (oldest comment first). */
  async unresolvedThreads(nodeId: string): Promise<ReviewThread[]> {
    const json = JSON.parse(await this.exec(['api', 'graphql', '-f', `query=${THREADS_QUERY}`, '-f', `id=${nodeId}`])) as {
      data?: { node: { reviewThreads: { nodes: RawThread[] } } | null };
      errors?: { message: string }[];
    };
    if (!json.data?.node) throw new GhError('other', json.errors?.map((e) => e.message).join('; ') || 'PR not found');
    return json.data.node.reviewThreads.nodes.filter((t) => !t.isResolved).map(toThread);
  }

  /**
   * Every review thread of one PR (resolved ones too) with its comments, plus the PR's head commit
   * and state: what review follow-up needs on each poll, in one query.
   */
  async prThreads(nodeId: string): Promise<{ head: string | null; state: string; threads: (ReviewThread & { isResolved: boolean })[] }> {
    const json = JSON.parse(await this.exec(['api', 'graphql', '-f', `query=${PR_THREADS_QUERY}`, '-f', `id=${nodeId}`])) as {
      data?: { node: { headRefOid?: string | null; state?: string; reviewThreads: { nodes: RawThread[] } } | null };
      errors?: { message: string }[];
    };
    if (!json.data?.node) throw new GhError('other', json.errors?.map((e) => e.message).join('; ') || 'PR not found');
    const n = json.data.node;
    return {
      head: n.headRefOid ?? null,
      state: n.state ?? 'OPEN',
      threads: n.reviewThreads.nodes.map(toThreadWithState),
    };
  }

  /** Files changed between two commits of a repo, with line counts (REST compare). */
  async compareFiles(repo: string, base: string, head: string): Promise<{ path: string; changes: number }[]> {
    const out = await this.exec(['api', `repos/${repo}/compare/${base}...${head}`]);
    const json = JSON.parse(out || '{}') as { files?: { filename: string; changes?: number }[] };
    return (json.files ?? []).map((f) => ({ path: f.filename, changes: f.changes ?? 0 }));
  }

  /** Posts a reply in a review thread (as the gh user). Returns the comment URL. */
  async replyToThread(threadId: string, body: string): Promise<string | null> {
    const json = JSON.parse(await this.exec(['api', 'graphql', '-f', `query=${REPLY_MUTATION}`, '-f', `threadId=${threadId}`, '-f', `body=${body}`])) as {
      data?: { addPullRequestReviewThreadReply?: { comment?: { url?: string } } };
      errors?: { message: string }[];
    };
    if (json.errors?.length) throw new GhError('other', json.errors.map((e) => e.message).join('; '));
    return json.data?.addPullRequestReviewThreadReply?.comment?.url ?? null;
  }

  async resolveThread(threadId: string): Promise<void> {
    const json = JSON.parse(await this.exec(['api', 'graphql', '-f', `query=${RESOLVE_MUTATION}`, '-f', `threadId=${threadId}`])) as {
      data?: { resolveReviewThread?: { thread?: { isResolved?: boolean } } };
      errors?: { message: string }[];
    };
    if (json.errors?.length) throw new GhError('other', json.errors.map((e) => e.message).join('; '));
    if (!json.data?.resolveReviewThread?.thread?.isResolved) throw new GhError('other', 'GitHub did not resolve the thread');
  }

  /**
   * Merges a PR with the given method (MERGE | SQUASH | REBASE), only while its head is still
   * `head`: GitHub refuses the merge if a commit was pushed after that one.
   */
  async mergePr(url: string, method: string, head: string): Promise<void> {
    const flag = method === 'SQUASH' ? '--squash' : method === 'REBASE' ? '--rebase' : '--merge';
    await this.exec(['pr', 'merge', url, flag, '--match-head-commit', head]);
  }

  /**
   * Submits a review (REST: POST /repos/{repo}/pulls/{n}/reviews). Without `event` the review
   * stays PENDING (visible only to the viewer until they submit it on GitHub).
   */
  async createReview(repo: string, number: number, payload: GhReviewPayload): Promise<{ url: string | null }> {
    // A bare approval has no body: leave the field out rather than send an empty one.
    const { body, ...rest } = payload;
    const out = await this.exec(['api', '-X', 'POST', `repos/${repo}/pulls/${number}/reviews`, '--input', '-'], {
      input: JSON.stringify(body ? payload : rest),
    });
    const res = JSON.parse(out || '{}') as { html_url?: string };
    return { url: res.html_url ?? null };
  }

  async closePr(url: string): Promise<void> {
    await this.exec(['pr', 'close', url]);
  }

  /** `gh repo clone` into `dir` as a partial clone (history without file contents up front). */
  async cloneRepo(repo: string, dir: string): Promise<void> {
    await this.exec(['repo', 'clone', repo, dir, '--', '--filter=blob:none', '--no-checkout'], { maxBuffer: 50 * 1024 * 1024 });
  }

  /** Member logins of a team ("org/slug"). */
  async teamMembers(team: string): Promise<string[]> {
    const [org, slug] = team.split('/');
    const out = await this.exec(['api', `orgs/${org}/teams/${slug}/members`, '--paginate', '--jq', '.[].login']);
    return out
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean);
  }

  /** Teams the user belongs to, as "org/slug" (for the Settings › GitHub picker). */
  async myTeams(): Promise<string[]> {
    const out = await this.exec(['api', 'user/teams', '--paginate', '--jq', '.[] | .organization.login + "/" + .slug']);
    return out
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean)
      .sort();
  }

  async prDetails(url: string): Promise<GhPrDetails> {
    const raw = JSON.parse(
      await this.exec(['pr', 'view', url, '--json', 'title,body,author,baseRefName,headRefName,headRefOid,isCrossRepository,files,commits']),
    ) as Omit<GhPrDetails, 'author'> & { author?: { login?: string } | null };
    return { ...raw, author: raw.author?.login ?? null, files: raw.files ?? [], commits: raw.commits ?? [] };
  }

  async prDiff(url: string): Promise<string> {
    return this.exec(['pr', 'diff', url, '--color', 'never'], { maxBuffer: 200 * 1024 * 1024 });
  }

  /** Opens a pull request from a pushed branch; returns its URL. */
  async createPr(repo: string, o: { base: string; head: string; title: string; body: string; draft: boolean }): Promise<string> {
    const out = await this.exec(
      ['pr', 'create', '--repo', repo, '--base', o.base, '--head', o.head, '--title', o.title, '--body-file', '-', ...(o.draft ? ['--draft'] : [])],
      { input: o.body },
    );
    const url = /https:\/\/\S+\/pull\/\d+/.exec(out)?.[0];
    if (!url) throw new Error(`gh pr create gave no PR link: ${out.trim().slice(0, 300)}`);
    return url;
  }

  /**
   * One issue with its comments. `gh issue view` also answers for a pull request's number, which is
   * refused here: a pull request is not a task to start from.
   */
  async issue(repo: string, number: number): Promise<Issue> {
    const fields = 'number,title,body,state,url,author,labels,assignees,comments,createdAt,updatedAt';
    const raw = JSON.parse(await this.exec(['issue', 'view', String(number), '--repo', repo, '--json', fields])) as RawIssue;
    if (/\/pull\/\d+$/.test(raw.url)) throw new Error(`${repo}#${number} is a pull request, not an issue`);
    return toIssue(repo, raw);
  }

  /** The open issues assigned to me in these repositories, most recently changed first. */
  async assignedIssues(repos: string[]): Promise<IssueStub[]> {
    const valid = repos.filter((s) => /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(s));
    const out: IssueStub[] = [];
    // A search takes a limited number of terms, so the repositories go in groups.
    for (let i = 0; i < valid.length; i += 20) {
      const args = ['search', 'issues', '--assignee', '@me', '--state', 'open', '--sort', 'updated', '--limit', '100'];
      for (const r of valid.slice(i, i + 20)) args.push('--repo', r);
      const rows = JSON.parse(await this.exec([...args, '--json', 'number,title,repository,url,labels,updatedAt,author,isPullRequest'])) as RawIssueStub[];
      out.push(...rows.filter((r) => !r.isPullRequest).map(toIssueStub));
    }
    return out.sort((a, b) => b.updatedAt - a.updatedAt);
  }

  /** The repo's default branch (owner/repo). */
  async defaultBranch(repo: string): Promise<string | null> {
    return (await this.exec(['repo', 'view', repo, '--json', 'defaultBranchRef', '--jq', '.defaultBranchRef.name'])).trim() || null;
  }

  /**
   * Default branch (and archived flag) of many repos: one GraphQL call per 50, by alias. Repos that
   * don't exist or can't be seen are left out.
   */
  async repoInfos(slugs: string[]): Promise<Map<string, { defaultBranch: string | null; archived: boolean }>> {
    const out = new Map<string, { defaultBranch: string | null; archived: boolean }>();
    const valid = slugs.filter((s) => /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(s));
    for (let i = 0; i < valid.length; i += 50) {
      const batch = valid.slice(i, i + 50);
      const query = repoInfosQuery(batch);
      // Missing repos come back as errors next to the data that did resolve.
      const json = JSON.parse(await this.exec(['api', 'graphql', '-f', `query=${query}`], { partialData: true })) as {
        data?: Record<string, { nameWithOwner: string; isArchived: boolean; defaultBranchRef: { name: string } | null } | null>;
      };
      for (const r of Object.values(json.data ?? {}))
        if (r) out.set(r.nameWithOwner.toLowerCase(), { defaultBranch: r.defaultBranchRef?.name ?? null, archived: r.isArchived });
    }
    return out;
  }

  /** A team's repos ("org/slug"): full name, archived, last push. */
  async teamRepos(team: string): Promise<{ slug: string; archived: boolean; pushedAt: number }[]> {
    const [org, slug] = team.split('/');
    const out = await this.exec([
      'api',
      `orgs/${org}/teams/${slug}/repos`,
      '--paginate',
      '--jq',
      '.[] | [.full_name, (.archived | tostring), (.pushed_at // "")] | @tsv',
    ]);
    return out
      .split('\n')
      .map((l) => l.trim().split('\t'))
      .filter((p) => p[0])
      .map(([full, archived, pushed]) => ({ slug: full!, archived: archived === 'true', pushedAt: pushed ? Date.parse(pushed) || 0 : 0 }));
  }

  /** Names in a repo's root folder (default branch). */
  async rootNames(repo: string): Promise<string[]> {
    return (await this.exec(['api', `repos/${repo}/contents`, '--jq', '.[].name']))
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean);
  }

  /** One file's text from a repo's default branch, or null when it isn't there. */
  async fileText(repo: string, path: string): Promise<string | null> {
    try {
      return await this.exec(['api', `repos/${repo}/contents/${path}`, '-H', 'Accept: application/vnd.github.raw']);
    } catch (e) {
      if (e instanceof GhError && e.kind === 'other' && /404|Not Found/i.test(e.message)) return null;
      throw e;
    }
  }

  /** The PR head and its checks: pending until every check finished; failing ones with their Actions run id. */
  async prChecks(url: string): Promise<PrChecks> {
    const raw = JSON.parse(await this.exec(['pr', 'view', url, '--json', 'headRefOid,statusCheckRollup'])) as {
      headRefOid?: string;
      statusCheckRollup?: RawCheck[] | null;
    };
    return checksOf(raw.headRefOid ?? null, raw.statusCheckRollup ?? []);
  }

  /** Logs of the failed steps of an Actions run (`gh run view --log-failed`), tail-capped. */
  async failedRunLog(repo: string, runId: string, maxChars = 20_000): Promise<string> {
    const out = await this.exec(['run', 'view', runId, '--repo', repo, '--log-failed'], { maxBuffer: 100 * 1024 * 1024 });
    return out.length > maxChars ? `… (${out.length - maxChars} earlier characters)\n${out.slice(-maxChars)}` : out;
  }
}
