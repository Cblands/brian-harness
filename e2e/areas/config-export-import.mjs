import { existsSync, rmSync } from 'node:fs';
import { check } from '../lib/check.mjs';
import { sleep } from '../lib/wait.mjs';

/** Builds a setup worth exporting (a provider, models, a persona, accounts) and exports it to `exportPath`. */
export async function configExport({ invoke, profile, exportPath, harnessTest }) {
  await invoke('providers:create', { id: 'team-proxy', label: 'Team proxy', family: 'openai', baseUrl: 'https://llm.example.com/v1' });
  await invoke('models:create', {
    provider: 'team-proxy',
    id: 'house-model',
    displayName: 'House model',
    inPrice: 0.5,
    outPrice: 2,
    cacheReadPrice: 0.05,
    cacheWritePrice: null,
    contextWindow: 64000,
  });
  await invoke('models:update', { provider: 'anthropic', id: 'claude-sonnet-5', patch: { inPrice: 2.5 } });
  await invoke('personas:create', { name: 'Reviewer', systemPrompt: 'Review code tersely.' });
  const iso = await invoke('accounts:create', { provider: 'anthropic', kind: 'cli', label: 'Max (isolated)' });
  await invoke('accounts:create', { provider: 'openai', kind: 'cli', label: 'ChatGPT (isolated)' });
  await invoke('accounts:update', { id: iso.id, patch: { budgetUsd: 25 } });
  // A path sent by the page is refused: the file is only ever the one chosen in the save dialog.
  rmSync(exportPath, { force: true });
  const withPath = await invoke('config:export', { path: exportPath }).then(
    () => 'accepted',
    (e) => String(e.message ?? e),
  );
  check('export takes no path from the page', /Invalid config:export payload/.test(withPath) && !existsSync(exportPath), withPath.split('\n')[0]);
  await harnessTest('pickNext', [exportPath]);
  const exp = await invoke('config:export');
  const expText = JSON.stringify(exp.config);
  check(
    'export has setup but no secrets or config dirs',
    exp.config.providers.some((p) => p.id === 'team-proxy') && !expText.includes('configDir') && !expText.includes(profile),
    `${exp.config.providers.length} providers, ${exp.config.models.length} models, ${exp.config.personas.length} personas, ${exp.config.accounts.length} accounts`,
  );
}

/** Imports that export into a wiped profile: everything comes back except credentials. */
export async function configImport({ launch, profile, exportPath }) {
  const h = await launch(profile, { wipe: true });
  try {
    const { invoke, shot, nav, tab } = h;
    await sleep(800);
    check('wiped profile starts empty', (await invoke('accounts:list')).length === 0 && !(await invoke('providers:list')).some((p) => p.id === 'team-proxy'));
    // The main process shows what the file would change first; a no there writes nothing.
    await h.harnessTest('answerConfirmations', false);
    await h.harnessTest('pickNext', [exportPath]);
    const declined = await invoke('config:import');
    const asked = (await h.harnessTest('confirmations')).at(-1);
    check(
      'an import is shown before it is applied, and a no imports nothing',
      declined === null &&
        asked?.message === 'Import exported-config.json?' &&
        asked.detail.includes('new: Team proxy at https://llm.example.com/v1') &&
        asked.detail.includes('2 new, added without credentials') &&
        (await invoke('accounts:list')).length === 0 &&
        !(await invoke('providers:list')).some((p) => p.id === 'team-proxy'),
      `${JSON.stringify(declined)} | ${asked?.message} | ${asked?.detail?.replaceAll('\n', ' ')}`,
    );
    await h.harnessTest('answerConfirmations', true);
    await h.harnessTest('pickNext', [exportPath]);
    const imp = await invoke('config:import');
    const providers = await invoke('providers:list');
    const models = await invoke('models:list');
    const personas = await invoke('personas:list');
    const accounts = await invoke('accounts:list');
    const states = await Promise.all(accounts.map((a) => invoke('accounts:refreshLogin', { id: a.id })));
    check(
      'import restores providers, models with prices, personas',
      providers.some((p) => p.id === 'team-proxy' && p.baseUrl === 'https://llm.example.com/v1') &&
        models.some((m) => m.provider === 'team-proxy' && m.id === 'house-model' && m.outPrice === 2) &&
        models.find((m) => m.provider === 'anthropic' && m.id === 'claude-sonnet-5')?.inPrice === 2.5 &&
        personas.some((p) => p.name === 'Reviewer'),
      JSON.stringify(imp.summary),
    );
    check(
      'imported accounts are listed as needing credentials',
      accounts.length === 2 && states.every((s) => s.status === 'logged_out') && accounts.every((a) => a.config.configDir?.startsWith(profile)),
      accounts.map((a, i) => `${a.label}: ${states[i].status}`).join('; '),
    );
    await nav('Settings');
    await tab('Accounts');
    await sleep(500);
    // Rename an account in place (click the name, type, Enter).
    await h.page.getByRole('button', { name: /^Max \(isolated\)/ }).click();
    const input = h.page.getByRole('textbox', { name: 'Account name' });
    await input.fill('Max — work');
    await input.press('Enter');
    await sleep(500);
    const renamed = (await invoke('accounts:list')).some((a) => a.label === 'Max — work');
    check('account can be renamed after it is added', renamed);
    await shot('after-import-accounts');
  } catch (e) {
    check('config import completed', false, e.stack ?? String(e));
  } finally {
    await h.app.close();
  }
}
