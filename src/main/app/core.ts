import { chmodSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { app, BrowserWindow, nativeTheme } from 'electron';
import type { ThemePref } from '@shared/types';
import { BackendRegistry } from '../backends/registry';
import type { BackendContext } from '../backends/types';
import { openDatabase } from '../db/db';
import { createRepos } from '../db/repos/index';
import { Tracker } from '../metrics/metrics';
import type { ProcessRegistry } from '../platform/procs';
import { PushBus } from '../platform/push';
import { resolveShellPath } from '../platform/shellEnv';
import { KeychainKeyedSecrets, KeychainSecrets } from '../providers/secrets';
import { AdminKeys } from '../usage/usageSync';
import type { Changed, Core } from './context';
import { setGitConfigDir } from '../platform/gitConfig';

/** The data folder, the database and its repos, the theme, the push bus, metrics, backends, secrets. */
export function wireCore(d: { procs: ProcessRegistry }): Core {
  const { procs } = d;
  const userDataDir = app.getPath('userData');
  const cliWorkDir = join(userDataDir, 'cli-work');
  // The data folder holds the database, the logins and the token files. macOS makes Application Support
  // private already; a folder named with BRIAN_USER_DATA can be anywhere, so it is made private here.
  mkdirSync(userDataDir, { recursive: true, mode: 0o700 });
  chmodSync(userDataDir, 0o700);
  mkdirSync(cliWorkDir, { recursive: true, mode: 0o700 });
  // The git configuration Brian writes for its own git calls (platform/gitConfig.ts).
  setGitConfigDir(join(userDataDir, 'git-config'));

  const db = openDatabase(join(userDataDir, 'harness.db'));
  const repos = createRepos(db);
  repos.messages.recoverInterrupted();
  // nativeTheme drives prefers-color-scheme in every renderer (main window + popover)
  // and native controls, so the CSS media queries need no extra wiring.
  nativeTheme.themeSource = (repos.settings.get('theme') as ThemePref | null) ?? 'system';

  const push = new PushBus(() => BrowserWindow.getAllWindows());
  const tracker = new Tracker(db);
  const ctx: BackendContext = {
    userDataDir,
    cliWorkDir,
    procs,
    shellPath: resolveShellPath,
    knownModels: (provider) => repos.models.list(provider),
  };
  void resolveShellPath();
  const registry = new BackendRegistry(ctx);
  const secrets = new KeychainSecrets(repos);
  const keyedSecrets = new KeychainKeyedSecrets(repos);
  const adminKeys = new AdminKeys(repos);

  const changed: Changed = (what) => push.send(`${what}:changed`, undefined);

  return { userDataDir, db, repos, push, tracker, ctx, registry, secrets, keyedSecrets, adminKeys, procs, changed };
}
