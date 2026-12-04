import { join } from 'node:path';
import { app } from 'electron';
import { openDatabase } from '../db/db';
import { createRepos } from '../db/repos/index';
import type { ProcessRegistry } from '../platform/procs';
import { PushBus } from '../platform/push';
import { resolveShellPath } from '../platform/shellEnv';
import type { Core } from './context';

/** The data folder, the database and its repos, the push bus. */
export function wireCore(d: { procs: ProcessRegistry }): Core {
  const { procs } = d;
  const userDataDir = app.getPath('userData');

  const db = openDatabase(join(userDataDir, 'harness.db'));
  const repos = createRepos(db);
  repos.messages.recoverInterrupted();

  const push = new PushBus();
  void resolveShellPath();

  return { userDataDir, db, repos, push, procs };
}
