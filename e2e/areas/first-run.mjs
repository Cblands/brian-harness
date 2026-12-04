import { readFileSync } from 'node:fs';
import { check } from '../lib/check.mjs';
import { errText } from '../lib/ipc.mjs';
import { sleep } from '../lib/wait.mjs';

/**
 * A first launch on an empty profile: the setup wizard's start, the one-time autonomy choice,
 * finishing into the Inbox, then the main window's basics (version bar, backends, tray, the
 * crane) and IPC payload validation. Expects an app launched with `onboarding: true`.
 */
export async function firstRun({ page, invoke, shot, trayTitle }) {
  await sleep(800);
  {
    // A first run opens the onboarding wizard (full window, no sidebar).
    const wizard = page.getByTestId('onboarding');
    const open = (await wizard.count()) === 1 && (await wizard.getAttribute('data-step')) === 'welcome' && (await page.locator('nav.nav').count()) === 0;
    await shot('onboarding-welcome');
    check('first run opens the onboarding wizard at Welcome (no sidebar), no accounts', open && (await invoke('accounts:list')).length === 0);
    await page.getByRole('button', { name: 'Continue' }).click();
    await sleep(400);
  }
  {
    // Nothing ships above Observe; the wizard's start step asks once how to start.
    const levels = await invoke('autonomy:list');
    const choice = page.getByTestId('first-run-choice');
    const shown = (await choice.count()) === 1;
    await shot('first-run-choice');
    await page.getByRole('button', { name: 'Start with everything in Observe (recommended)' }).click();
    await sleep(400);
    const step = await page.getByTestId('onboarding').getAttribute('data-step');
    check(
      'every task kind ships at Observe; the start step offers the one-time choice, and choosing Observe makes it and moves on',
      levels.every((t) => t.autonomy === 'observe') && shown && step === 'model' && (await invoke('setup:firstRun')).pending === false,
      `${
        levels
          .filter((t) => t.autonomy !== 'observe')
          .map((t) => t.kind)
          .join(', ') || 'all observe'
      }; step ${step}`,
    );
    await page.getByTestId('finish-setup').click();
    await sleep(400);
    const ob = await invoke('onboarding:get');
    check(
      'Finish setup leaves for the Inbox; with a step done there is no setup banner',
      (await page.locator('nav.nav').count()) === 1 && !!ob.state?.finishedAt && !ob.autoOpen && (await page.getByTestId('setup-banner').count()) === 0,
      JSON.stringify(ob.banner),
    );
  }
  {
    const pkgVersion = JSON.parse(readFileSync('package.json', 'utf8')).version;
    const bar = (await page.getByTestId('build-info').textContent()) ?? '';
    check('the bottom bar shows the version and when it was built', bar.includes(`Brian v${pkgVersion}`) && /built \w/.test(bar), bar);
  }
  await shot('first-run');
  const backends = await invoke('backends:status');
  check('backends detected', backends.length === 4, backends.map((b) => `${b.id}:${b.available ? 'ok' : 'missing'}`).join(', '));
  check('tray starts empty', (await trayTitle()) === '', JSON.stringify(await trayTitle()));
  {
    const bubble = page.locator('.crane-bubble');
    const quote = 'you may not have heard, but my dad is a master clock repairer';
    const quietAtLaunch = (await bubble.count()) === 0;
    await page.getByRole('button', { name: 'Brian' }).click();
    await sleep(300);
    const onClick = (await bubble.textContent().catch(() => '')) === quote;
    await shot('crane-bubble');
    await sleep(5500);
    const goneAfter5s = (await bubble.count()) === 0;
    check(
      'crane speech bubble: quiet at launch, shows on click, gone after 5 s',
      quietAtLaunch && onClick && goneAfter5s,
      `${quietAtLaunch} ${onClick} ${goneAfter5s}`,
    );
  }
  const bad = await invoke('accounts:create', { provider: 'NOT A SLUG', kind: 'cli', label: 'x' }).then(() => 'accepted', errText);
  check('IPC rejects invalid payloads', bad.includes('Invalid accounts:create payload'), bad.split('\n')[0].slice(0, 90));
}
