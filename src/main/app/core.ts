import { join } from 'node:path';
import { app } from 'electron';
import { openDatabase } from '../db/db';
import { createRepos } from '../db/repos/index';
import type { Core } from './context';

/** The data folder, the database and its repos. */
export function wireCore(): Core {
  const userDataDir = app.getPath('userData');

  const db = openDatabase(join(userDataDir, 'harness.db'));
  const repos = createRepos(db);
  repos.messages.recoverInterrupted();

  return { userDataDir, db, repos };
}
