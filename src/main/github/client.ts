import type { PrReviewers } from '@shared/types';
import { mapLimit } from '../lib/mapLimit';
import { GhError, runGh, type Exec, type GhExecOpts } from './client/exec';
import { toActivity, toReviewers, toSearchPr, toStub, type RawActivity, type RawPr, type RawReviewers, type RawStub } from './client/mappers';
import { ACTIVITY_QUERY, LIGHT_SEARCH_QUERY, PR_DETAILS_QUERY, REVIEWERS_QUERY, SEARCH_QUERY } from './client/queries';
import type { GhPrActivity, GhPrDetails, GhPrStub, GhSearchPr } from './client/types';

// The pieces live in ./client/ (running gh and its errors, GraphQL queries, API-node mappers, types); importers use this file.
export { mapLimit };
export { GhError, describeGhCall, ghFailureMessage } from './client/exec';
export { ciStateOf } from './client/mappers';
export type { GhPrActivity, GhPrDetails, GhPrStub, GhSearchPr } from './client/types';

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
    const raw = JSON.parse(await this.exec(['pr', 'view', url, '--json', 'title,body,author,baseRefName,headRefName,headRefOid,files,commits'])) as Omit<
      GhPrDetails,
      'author'
    > & { author?: { login?: string } | null };
    return { ...raw, author: raw.author?.login ?? null, files: raw.files ?? [], commits: raw.commits ?? [] };
  }

  async prDiff(url: string): Promise<string> {
    return this.exec(['pr', 'diff', url, '--color', 'never'], { maxBuffer: 200 * 1024 * 1024 });
  }
}
