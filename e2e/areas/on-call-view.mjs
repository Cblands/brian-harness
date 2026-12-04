import { join } from 'node:path';
import { check } from '../lib/check.mjs';
import { ME } from '../lib/oncall-world.mjs';
import { sleep, waitFor } from '../lib/wait.mjs';

/** The On-call view: the health strip, the alert's drawer with its report, and the layout in a narrower window. */
export async function alertDrawer({ outDir, page, invoke, shot, nav, a1 }) {
  await nav('On-call');
  check(
    'On-call health strip offers Run in Terminal for the expired profile (no Inbox item)',
    (await page.getByRole('button', { name: 'Run in Terminal' }).count()) === 1 && !(await invoke('inbox:list')).some((i) => /AWS login/.test(i.title)),
  );
  await page.locator(`tr[data-alert="${a1.tinyId}"]`).click();
  await sleep(600);
  const verdicts = await page.getByTestId('verdict').count();
  const drawer = await page.getByTestId('alert-report').textContent();
  await shot('oncall-view');
  check(
    'On-call view: alerts with runbook and verdict chips, drawer with the report and the health strip',
    verdicts >= 2 && /What the data shows/.test(drawer ?? '') && (await page.getByTestId('oncall-health').textContent()).includes('AWS stage'),
    `${verdicts} chips`,
  );

  // ---- Layout in a narrower window (1000 px wide): nothing clipped or squeezed ----
  {
    await page.setViewportSize({ width: 1000, height: 760 });
    await sleep(400);
    const fits = await page.evaluate(() => {
      const wrap = document.querySelector('.table-scroll');
      const btn = [...document.querySelectorAll('[data-testid="alerts-table"] button')].find((b) => /investigate/i.test(b.textContent ?? ''));
      const line = btn ? parseFloat(getComputedStyle(btn).lineHeight) || 20 : 20;
      return { overflow: wrap ? wrap.scrollWidth - wrap.clientWidth : -1, buttonOneLine: btn ? btn.getBoundingClientRect().height < line * 1.8 + 12 : false };
    });
    const inWindow = async (trigger) => {
      await trigger.click();
      const pop = page.getByRole('dialog', { name: /investigate with/i });
      await pop.waitFor({ timeout: 5000 });
      const box = await pop.boundingBox();
      await page.screenshot({ path: join(outDir, 'oncall-picker.png') });
      await page.keyboard.press('Escape');
      return !!box && box.x >= 0 && box.y >= 0 && box.x + box.width <= 1000 && box.y + box.height <= 760;
    };
    const drawerPick = await inWindow(page.getByTestId('alert-drawer').getByRole('button', { name: /investigate with/i }));
    await page.getByTestId('alert-drawer').scrollIntoViewIfNeeded();
    await page.locator('[data-testid="alerts-table"]').scrollIntoViewIfNeeded();
    const rowPick = await inWindow(page.locator(`tr[data-alert="${a1.tinyId}"]`).getByRole('button', { name: /investigate with/i }));
    await shot('oncall-narrow');
    check(
      'On-call at 1000 px: the table fits (no sideways scroll), Investigate stays on one line, and the ▾ picker opens fully on screen in the drawer and in the table',
      fits.overflow <= 0 && fits.buttonOneLine && drawerPick && rowPick,
      `${JSON.stringify(fits)} drawer=${drawerPick} row=${rowPick}`,
    );
    await page.setViewportSize({ width: 1200, height: 800 });
    await sleep(300);
  }
}

/** An investigation that hit an expired AWS login says so on its row and in the drawer; then Settings › On-call and the profile's token estimate. */
export async function expiredLoginAndSettings({ page, invoke, shot, nav, tab, og }) {
  {
    const a5 = og.addAlert({ message: 'Queue depth high on stage workers', priority: 'P4', owner: ME, source: 'stage-alarms' });
    await invoke('oncall:pollNow');
    await invoke('alerts:investigate', { id: a5.id });
    const inv5 = await waitFor(
      'the stage investigation',
      async () => {
        const i = (await invoke('alerts:get', { id: a5.id })).investigations.find((x) => x.alertId === a5.id);
        return i && i.status !== 'running' ? i : null;
      },
      60_000,
    );
    await nav('On-call');
    const row5 = page.locator(`tr[data-alert="${a5.tinyId}"]`);
    await row5.click();
    await sleep(800);
    const chip5 = await row5.getByTestId('verdict-login').count();
    const notice5 =
      (await page
        .getByTestId('report-login')
        .textContent()
        .catch(() => '')) ?? '';
    const drawerTop = await page.getByTestId('alert-drawer').evaluate((el) => el.getBoundingClientRect().top);
    await shot('oncall-login-expired');
    check(
      'an investigation that hit the expired stage login records it: "AWS login expired" on its row; the drawer scrolls into view and offers Log in to stage',
      inv5.needsLogin?.length === 1 &&
        inv5.needsLogin[0].label === 'stage' &&
        inv5.needsLogin[0].profile === 'fake-sso' &&
        chip5 === 1 &&
        /Log in to stage/.test(notice5) &&
        drawerTop < 800,
      `${JSON.stringify(inv5.needsLogin)} chip=${chip5} drawerTop=${Math.round(drawerTop)} notice=${notice5.slice(0, 60)}`,
    );
  }
  await nav('Settings');
  await tab('On-call');
  await shot('settings-oncall');
  await nav('Brain');
  await tab('Profile');
  check('Brain › Profile shows the token estimate', /tokens sent/.test((await page.getByTestId('profile-tokens').textContent()) ?? ''));
}
