import { nativeTheme } from 'electron';
import type { Orchestrator } from '../chat/orchestrator';
import { createHandlers } from '../ipc/handlers';
import { registerIpc } from '../ipc/register';
import type { AccountsService } from '../providers/accounts';
import type { Core } from './context';

/** Everything the IPC handlers reach, grouped by the stage that built it. */
export interface IpcDeps {
  core: Core;
  accounts: AccountsService;
  orchestrator: Orchestrator;
}

/** Assembles the handler deps (adding the dialogs, the theme switch and a few adapters) and registers every channel. */
export function wireIpc(d: IpcDeps): void {
  const { repos, registry, secrets, ctx, push, changed } = d.core;
  const { accounts, orchestrator } = d;

  registerIpc(
    createHandlers({
      repos,
      registry,
      secrets,
      accounts,
      orchestrator,
      ctx,
      setTheme: (theme) => {
        nativeTheme.themeSource = theme;
        push.send('theme:changed', theme);
      },
      changed,
    }),
  );
}
