import { readFile, writeFile } from 'node:fs/promises';
import type { ImportSummary } from '@shared/types';
import type { setupRequests } from '@shared/ipc/setup';
import { exportConfig, importConfig } from '../../setup/configTransfer';
import type { AreaHandlers, HandlerDeps } from './deps';
import type { Helpers } from './helpers';

export function setupHandlers(d: HandlerDeps, h: Helpers) {
  const { repos } = d;
  const { allocateCliDir } = h;
  /** The one-time start choice shows on a first run: no accounts and no choice made yet. */
  const firstRunPending = () => !d.repos.settings.get('first_run_choice') && d.repos.accounts.list().length === 0;
  const importFile = async (given?: string): Promise<{ path: string; summary: ImportSummary } | null> => {
    const path = given ?? (await d.pickOpenPath());
    if (!path) return null;
    let raw: unknown;
    try {
      raw = JSON.parse(await readFile(path, 'utf8'));
    } catch (e) {
      throw new Error(`Could not read ${path}: ${e instanceof Error ? e.message : String(e)}`, { cause: e });
    }
    const summary = importConfig(d.repos, raw, allocateCliDir, d.db);
    for (const what of ['providers', 'models', 'accounts'] as const) d.changed(what);
    if (summary.autonomy) d.autonomyChanged();
    return { path, summary };
  };

  return {
    'config:export': async (r) => {
      const path = r?.path ?? (await d.pickSavePath('brian-config.json'));
      if (!path) return null;
      const config = exportConfig(repos);
      await writeFile(path, `${JSON.stringify(config, null, 2)}\n`, 'utf8');
      return { path, config };
    },
    'config:import': async (r) => importFile(r?.path),
    'setup:firstRun': () => ({ pending: firstRunPending() }),
    'setup:choose': async (r) => {
      if (!firstRunPending()) return { pending: false, imported: null };
      if (r.choice === 'observe') {
        repos.autonomy.allToObserve();
        repos.settings.set('first_run_choice', 'observe');
        d.autonomyChanged();
        return { pending: false, imported: null };
      }
      const imported = await importFile(r.path);
      if (!imported) return { pending: true, imported: null }; // cancelled: the choice stays open
      repos.settings.set('first_run_choice', 'import');
      return { pending: false, imported };
    },
  } satisfies AreaHandlers<typeof setupRequests>;
}
