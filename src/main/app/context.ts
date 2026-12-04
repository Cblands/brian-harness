import type { DB } from '../db/db';
import type { Repos } from '../db/repos/index';

/**
 * What nearly every wiring stage needs: storage.
 * Built once by wireCore (core.ts) and never mutated.
 */
export interface Core {
  userDataDir: string;
  db: DB;
  repos: Repos;
}
