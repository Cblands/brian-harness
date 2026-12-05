import { readFile, writeFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { CLEAR_WORD, RESET_WORD } from '@shared/reset';
import type { ImportSummary } from '@shared/types';
import type { setupRequests } from '@shared/ipc/setup';
import { exportConfig, importConfig } from '../../setup/configTransfer';
import { onboardingMetrics, testModelFor } from '../../setup/onboarding';
import type { AreaHandlers, HandlerDeps } from './deps';
import type { Helpers } from './helpers';

export function setupHandlers(d: HandlerDeps, h: Helpers) {
  const { repos } = d;
  const { allocateCliDir } = h;
  /** The one-time start choice shows on a first run: no accounts and no choice made yet. */
  const firstRunPending = () => !d.repos.settings.get('first_run_choice') && d.repos.accounts.list().length === 0;
  const importFile = async (): Promise<{ path: string; summary: ImportSummary } | null> => {
    const path = await d.pickOpenPath();
    if (!path) return null;
    let raw: unknown;
    try {
      raw = JSON.parse(await readFile(path, 'utf8'));
    } catch (e) {
      throw new Error(`Could not read ${path}: ${e instanceof Error ? e.message : String(e)}`, { cause: e });
    }
    // Nothing is written until the main process has shown what the file would change and got a yes.
    const summary = await importConfig({ repos: d.repos, db: d.db, confirm: d.confirm, allocateCliDir }, raw, basename(path));
    if (!summary) return null;
    for (const what of ['providers', 'models', 'accounts'] as const) d.changed(what);
    if (summary.autonomy) d.autonomyChanged();
    return { path, summary };
  };

  return {
    'config:export': async () => {
      const path = await d.pickSavePath('brian-config.json');
      if (!path) return null;
      const config = exportConfig(repos);
      await writeFile(path, `${JSON.stringify(config, null, 2)}\n`, 'utf8');
      return { path, config };
    },
    'config:import': () => importFile(),
    'setup:firstRun': () => ({ pending: firstRunPending() }),
    'setup:choose': async (r) => {
      if (!firstRunPending()) return { pending: false, imported: null };
      if (r.choice === 'observe') {
        repos.autonomy.allToObserve();
        repos.settings.set('first_run_choice', 'observe');
        d.autonomyChanged();
        return { pending: false, imported: null };
      }
      const imported = await importFile();
      if (!imported) return { pending: true, imported: null }; // cancelled: the choice stays open
      repos.settings.set('first_run_choice', 'import');
      return { pending: false, imported };
    },
    // The typed word is checked by the schema (z.literal) and again here; only the main window gets here.
    'app:reset': (r) => {
      if (r.confirm !== RESET_WORD) throw new Error(`Type ${RESET_WORD} to confirm`);
      d.requestReset();
      return { restarting: true as const };
    },
    'data:clear': (r) => {
      if (r.confirm !== CLEAR_WORD) throw new Error(`Type ${CLEAR_WORD} to confirm`);
      return d.clearData(r.what);
    },
    'onboarding:get': () => d.onboarding.view(),
    'onboarding:goto': (r) => d.onboarding.goto(r.step),
    'onboarding:advance': (r) => d.onboarding.advance(r.from, r.outcome, r.to),
    'onboarding:finish': () => d.onboarding.finish(),
    'onboarding:restart': () => d.onboarding.restart(),
    'onboarding:trackTest': (r) => d.onboarding.trackTest(r.step, r.ok, r.detail),
    'onboarding:detect': () => d.onboardingDetect(),
    'onboarding:testModel': (r) => {
      const a = repos.accounts.get(r.accountId);
      if (!a) throw new Error('Unknown account');
      return d.onboarding.testModel(a, testModelFor(repos, a));
    },
    // One PR search through the user's own gh login.
    'onboarding:testGithub': async () => {
      try {
        const login = await d.gh.login();
        const prs = await d.gh.searchPrs('is:pr is:open involves:@me', 20);
        d.onboarding.trackTest('github', true);
        return { login, count: prs.length };
      } catch (e) {
        d.onboarding.trackTest('github', false, e instanceof Error ? e.message : String(e));
        throw e;
      }
    },
    'onboarding:metrics': () => onboardingMetrics(d.db),
  } satisfies AreaHandlers<typeof setupRequests>;
}
