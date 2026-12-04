import type { GhPrStub, GhSearchPr } from '../../src/main/github/client';

/** The light search fields of a full search hit. */
function stubOf(pr: GhSearchPr): GhPrStub {
  return {
    nodeId: pr.nodeId,
    repo: pr.repo,
    number: pr.number,
    isDraft: pr.isDraft,
    updatedAt: pr.updatedAt,
    headSha: pr.headSha,
    authorLogin: pr.authorLogin,
    isBot: pr.isBot,
  };
}

/**
 * Light search + details on top of a fake's `searchPrs` (test fakes answer full searches): stubs come
 * from the full hits, and details are the latest full hit seen for each node.
 */
export function lightSearch(gh: { searchPrs(q: string): Promise<GhSearchPr[]> }) {
  const latest = new Map<string, GhSearchPr>();
  const calls: string[][] = [];
  return {
    calls,
    async searchPrStubs(q: string): Promise<GhPrStub[]> {
      const rows = await gh.searchPrs(q);
      for (const r of rows) latest.set(r.nodeId, r);
      return rows.map(stubOf);
    },
    async prSnapshots(ids: string[]): Promise<Map<string, GhSearchPr>> {
      calls.push(ids);
      return new Map(ids.filter((id) => latest.has(id)).map((id) => [id, latest.get(id)!]));
    },
  };
}
