import { openDatabase, type DB } from '../../src/main/db/db';
import { createRepos, type Repos } from '../../src/main/db/repos/index';
import { Tracker } from '../../src/main/metrics/metrics';

/** A new in-memory database, migrated and seeded as the app does at startup, with its repositories and an event tracker on it. */
export function testDb(): { db: DB; repos: Repos; tracker: Tracker } {
  const db = openDatabase(':memory:');
  return { db, repos: createRepos(db), tracker: new Tracker(db) };
}
