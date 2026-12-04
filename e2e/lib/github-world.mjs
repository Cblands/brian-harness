import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * The scripted GitHub that e2e/fakes/fake-gh.mjs answers from: `world` is the state, written to
 * `statePath` by save(). A check edits `world`, saves, then asks the app to poll. The fake gh
 * writes to the same file when the app posts, merges or closes, so a check that follows a write
 * reads the file back before it edits `world` again.
 *
 * Starts with me (login "me") in two teams, one PR of mine (#1) and three by other people: #10
 * and #20 by members of one of my teams, #30 by a bot.
 */
export function createGitHubWorld(statePath) {
  const iso = (t) => new Date(t).toISOString();
  const T = Date.now();
  const prNode = (n, author, over = {}) => ({
    id: `N${n}`,
    number: n,
    title: `Change ${n}`,
    url: `https://github.com/acme/web/pull/${n}`,
    isDraft: false,
    createdAt: iso(T - 86_400_000),
    updatedAt: iso(T - 60_000),
    reviewDecision: 'REVIEW_REQUIRED',
    mergeable: 'MERGEABLE',
    additions: 10,
    deletions: 2,
    changedFiles: 1,
    headRefName: 'feat',
    baseRefName: 'main',
    headRefOid: 'sha1',
    repository: { nameWithOwner: 'acme/web' },
    author: { login: author },
    commits: { nodes: [{ commit: { statusCheckRollup: { state: 'SUCCESS' } } }] },
    ...over,
  });
  const activity = (over = {}) => ({
    id: 'N1',
    state: 'OPEN',
    merged: false,
    reviews: { nodes: [] },
    comments: { totalCount: 0, nodes: [] },
    reviewThreads: { nodes: [] },
    ...over,
  });
  const world = {
    login: 'me',
    teams: ['acme/web', 'acme/platform'],
    members: { 'acme/web': ['me', 'alice', 'dave', 'erin'], 'acme/platform': ['zoe'] },
    requested: [],
    prs: [
      prNode(1, 'me'),
      prNode(10, 'alice'),
      prNode(20, 'erin', { updatedAt: iso(T - 120_000) }),
      prNode(30, 'dependabot', { author: { login: 'dependabot', bot: true } }),
    ],
    activity: { N1: activity() },
  };
  const save = () => writeFileSync(statePath, JSON.stringify(world));
  save();
  return { statePath, world, save, iso, prNode, activity, env: { BRIAN_GH_BIN: resolve('e2e/fakes/fake-gh.mjs'), BRIAN_FAKE_GH_STATE: statePath } };
}
