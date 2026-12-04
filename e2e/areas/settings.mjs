import { check } from '../lib/check.mjs';
import { sleep } from '../lib/wait.mjs';

/** The Settings pages: screenshots of each tab, in-page help, Autonomy, the Pipelines editor, Repos and themes. */
export async function settingsPages({ page, invoke, shot, nav, tab }) {
  // ---- Settings screenshots + theme ----
  await nav('Settings');
  for (const t of ['Accounts', 'Providers', 'Models', 'General']) {
    await tab(t);
    await shot(`settings-${t.toLowerCase()}`);
  }
  // ---- Settings › Autonomy ----
  await tab('Autonomy');
  await sleep(300);
  {
    // In-page help: open on the first visit, collapsed after; the plain-language summary.
    const firstOpen = await page.getByTestId('howto-autonomy').evaluate((d) => d.open);
    const summary = (await page.getByTestId('on-its-own').textContent()) ?? '';
    await tab('General');
    await tab('Autonomy');
    const laterOpen = await page.getByTestId('howto-autonomy').evaluate((d) => d.open);
    await tab('Tools & skills');
    const mcpHelp = await page.getByTestId('howto-mcp').evaluate((d) => d.open && d.textContent.includes('turn on the tools you want'));
    const skillsHelp = await page.getByTestId('howto-skills').evaluate((d) => d.open);
    await shot('settings-tools-help');
    await tab('Autonomy');
    check(
      'in-page help: open on first visit, collapsed after; Tools & skills holds both MCP and Skills help; "What can Brian do on its own?" says nothing, out of the box',
      firstOpen &&
        !laterOpen &&
        mcpHelp &&
        skillsHelp &&
        /Without asking \(then tells you in the Inbox\): nothing\./.test(summary) &&
        /After you approve[^:]*: nothing/.test(summary) &&
        summary.includes('Skills: off'),
      `${firstOpen} ${laterOpen} ${mcpHelp} ${skillsHelp} | ${summary.slice(0, 160)}`,
    );
  }
  {
    const rows = await page.locator('tr[data-kind]').count();
    const allObserve = (await invoke('autonomy:list')).every((t) => t.autonomy === 'observe');
    await page.locator('tr[data-kind="github.merge"]').getByRole('radio', { name: 'Act with approval' }).click();
    await sleep(300);
    const raised = (await invoke('autonomy:list')).find((t) => t.kind === 'github.merge').autonomy;
    await shot('settings-autonomy');
    await page.getByRole('button', { name: 'Set everything to Observe' }).click();
    await sleep(300);
    const back = (await invoke('autonomy:list')).every((t) => t.autonomy === 'observe');
    check(
      'Settings › Autonomy: every kind starts at Observe, a click raises one, the panic button resets all',
      rows >= 12 && allObserve && raised === 'act_with_approval' && back,
      `${rows} kinds, raised=${raised}, reset=${back}`,
    );
  }
  {
    // Settings › Pipelines lists the seeded default; its editor shows the stages; a raised merge level warns; edits save.
    await tab('Pipelines');
    const listed = await page.locator('tr[data-pipeline]').count();
    const stagesText = (await page.locator('tr[data-pipeline="Default pipeline"] td').nth(1).textContent()) ?? '';
    await page.locator('tr[data-pipeline="Default pipeline"]').getByRole('button', { name: 'Default pipeline' }).click();
    await sleep(300);
    const editor = page.getByTestId('pipeline-editor');
    const cards = await editor.locator('[data-stage]').count();
    await editor.locator('[data-stage="gate"]').getByLabel('Merge level').selectOption('act_and_report');
    const warn = await page.getByTestId('merge-warning').count();
    await editor.getByLabel('Max fix cycles').fill('3');
    await editor.getByRole('button', { name: 'Save' }).click();
    await sleep(400);
    const saved = (await invoke('pipelines:list'))[0];
    await shot('settings-pipelines');
    await tab('Repos');
    const reposHelp = await page.getByTestId('howto-repos').count();
    await shot('settings-repos');
    check(
      'Settings › Pipelines: the seeded default (6 stages) opens in the editor, a raised merge level warns, edits save; Settings › Repos renders',
      listed === 1 &&
        stagesText === 'Review ×2 → Apply fixes → Watch CI → Comments → Validate → Gate' &&
        cards === 6 &&
        warn === 1 &&
        saved.maxFixCycles === 3 &&
        saved.stages[5].params.mergeLevel === 'act_and_report' &&
        reposHelp === 1,
      `${listed} listed; "${stagesText}"; ${cards} cards; warn=${warn}; maxFixCycles=${saved.maxFixCycles}`,
    );
    await invoke('pipelines:update', {
      id: saved.id,
      patch: { maxFixCycles: 2, stages: saved.stages.map((st, i) => (i === 5 ? { ...st, params: { ...st.params, mergeLevel: 'act_with_approval' } } : st)) },
    });
    await tab('Autonomy');
  }
  await invoke('settings:setTheme', { theme: 'dark' });
  await sleep(400);
  check('dark theme applies to renderer', await page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches));
  await tab('Providers');
  await shot('settings-providers-dark');
  await invoke('settings:setTheme', { theme: 'system' });
}
