import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { app } from 'electron';
import { BackendRegistry } from '../backends/registry';
import type { BackendContext } from '../backends/types';
import { openDatabase } from '../db/db';
import { createRepos } from '../db/repos/index';
import type { ProcessRegistry } from '../platform/procs';
import { PushBus } from '../platform/push';
import { resolveShellPath } from '../platform/shellEnv';
import type { Core } from './context';

/** The data folder, the database and its repos, the push bus, backends. */
export function wireCore(d: { procs: ProcessRegistry }): Core {
  const { procs } = d;
  const userDataDir = app.getPath('userData');
  const cliWorkDir = join(userDataDir, 'cli-work');
  mkdirSync(cliWorkDir, { recursive: true });

  const db = openDatabase(join(userDataDir, 'harness.db'));
  const repos = createRepos(db);
  repos.messages.recoverInterrupted();

  const push = new PushBus();
  const ctx: BackendContext = {
    userDataDir,
    cliWorkDir,
    procs,
    shellPath: resolveShellPath,
  };
  void resolveShellPath();
  const registry = new BackendRegistry(ctx);

  return { userDataDir, db, repos, push, ctx, registry, procs };
}
