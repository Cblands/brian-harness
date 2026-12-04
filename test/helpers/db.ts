import { openDatabase, type DB } from '../../src/main/db/db';
import { createRepos, type Repos } from '../../src/main/db/repos/index';

/** A new in-memory database, migrated and seeded as the app does at startup, with its repositories. */
export function testDb(): { db: DB; repos: Repos } {
  const db = openDatabase(':memory:');
  return { db, repos: createRepos(db) };
}
