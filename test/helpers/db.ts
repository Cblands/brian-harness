import type { PrRow } from '@shared/types';
import { openDatabase, type DB } from '../../src/main/db/db';
import { createRepos, type Repos } from '../../src/main/db/repos/index';
import { Tracker } from '../../src/main/metrics/metrics';

/** A new in-memory database, migrated and seeded as the app does at startup, with its repositories and an event tracker on it. */
export function testDb(): { db: DB; repos: Repos; tracker: Tracker } {
  const db = openDatabase(':memory:');
  return { db, repos: createRepos(db), tracker: new Tracker(db) };
}

/**
 * Counts the statements run on `db` from now on, whoever prepared them. Call it before the
 * repositories are made (`const db = openDatabase(':memory:'); const ran = countStatements(db);
 * const repos = createRepos(db)`), so that statements they keep are counted too.
 */
export function countStatements(db: DB): { n: number } {
  const ran = { n: 0 };
  const prepare = db.prepare.bind(db);
  // The database hands back the same statement for the same text, so each is wrapped once.
  const counted = new WeakSet<object>();
  (db as unknown as { prepare: unknown }).prepare = (sql: string) => {
    const st = prepare(sql) as unknown as Record<string, (...a: unknown[]) => unknown>;
    if (counted.has(st)) return st;
    counted.add(st);
    for (const m of ['run', 'get', 'all'] as const) {
      const call = st[m]!.bind(st);
      st[m] = (...a: unknown[]) => {
        ran.n++;
        return call(...a);
      };
    }
    return st;
  };
  return ran;
}

/** How many app events of one kind have been tracked. */
export function eventCount(db: DB, kind: string): number {
  return (db.prepare('SELECT COUNT(*) AS n FROM app_events WHERE kind = ?').get(kind) as { n: number }).n;
}

type PrInput = Omit<PrRow, 'closedAt'>;

/**
 * A PR as `repos.prs.upsert` takes it. The test says which PR it is, whose, and its head; everything it does not mention is a
 * one-line change into main that is mergeable, with no review, CI or team state. `id`, `url` and `nodeId` follow from repo and number.
 */
export function prRow(pr: Pick<PrInput, 'repo' | 'number' | 'title' | 'authorLogin' | 'isMine' | 'headRef' | 'headSha'> & Partial<PrInput>): PrInput {
  return {
    id: `${pr.repo}#${pr.number}`,
    url: `https://github.com/${pr.repo}/pull/${pr.number}`,
    authorIsBot: false,
    inTeam: false,
    isDraft: false,
    reviewDecision: null,
    myReviewRequested: false,
    ciState: null,
    additions: 1,
    deletions: 1,
    changedFiles: 1,
    baseRef: 'main',
    mergeable: 'MERGEABLE',
    mergeState: 'CLEAN',
    mergeMethod: 'SQUASH',
    nodeId: `PR_${pr.number}`,
    createdAt: 1,
    updatedAt: 2,
    ...pr,
  };
}
