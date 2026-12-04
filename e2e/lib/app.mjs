// Launching the built app (or a packaged one) on a throwaway profile, and running checks against it.
import { mkdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { _electron as electron } from 'playwright-core';
import { check } from './check.mjs';
import { sleep } from './wait.mjs';

/**
 * Returns launch(profile, { wipe, env, onboarding }), which starts the app with BRIAN_USER_DATA
 * set to the profile folder and BRIAN_TEST=1, and resolves to the Electron app, its first
 * window, an invoke(channel, payload) for IPC, and navigation and screenshot helpers.
 * Screenshots go to `outDir`; `executablePath` runs a packaged build instead of out/main/index.js.
 */
export function createLauncher({ outDir, executablePath }) {
  return async function launch(profile, { wipe = false, env: extraEnv = {}, onboarding = false } = {}) {
    if (wipe) rmSync(profile, { recursive: true, force: true });
    mkdirSync(profile, { recursive: true });
    // Areas that are not about setup start on the Inbox, not in the onboarding wizard (the switch works in test builds only).
    const env = { ...process.env, BRIAN_USER_DATA: profile, BRIAN_TEST: '1', ...(onboarding ? {} : { BRIAN_ONBOARDING: 'skip' }), ...extraEnv };
    delete env.ELECTRON_RUN_AS_NODE;
    // colorScheme: null stops Playwright's default light emulation so nativeTheme is observable.
    const app = await electron.launch({
      ...(executablePath ? { executablePath, args: [] } : { args: [resolve('out/main/index.js')] }),
      env,
      colorScheme: null,
    });
    // An app that never opens a window is closed here, so a failed launch leaves no process behind.
    const page = await app.firstWindow().catch(async (e) => {
      await app.close().catch(() => {});
      throw e;
    });
    await page.waitForLoadState('domcontentloaded');
    await page.setViewportSize({ width: 1200, height: 800 });
    const invoke = (channel, payload) => page.evaluate(([c, p]) => window.harness.invoke(c, p), [channel, payload]);
    return {
      app,
      page,
      invoke,
      shot: (name) => page.screenshot({ path: join(outDir, `${name}.png`) }),
      // Nav buttons may carry a count badge ("Inbox 1"), so match on the leading label.
      nav: async (label) => {
        await page
          .locator('nav.nav button', { hasText: new RegExp(`^${label}`) })
          .first()
          .click();
        await sleep(300);
      },
      tab: async (label) => {
        await page.getByRole('tab', { name: label }).click();
        await sleep(300);
      },
      trayTitle: () => app.evaluate(() => globalThis.__harnessTest.trayTitle()),
      livePids: () => app.evaluate(() => globalThis.__harnessTest.liveProcesses()),
      // Calls one of the main-process test hooks by name (they exist only when BRIAN_TEST=1).
      harnessTest: (fn, ...args) => app.evaluate((_e, [f, a]) => globalThis.__harnessTest[f](...a), [fn, args]),
    };
  };
}

/**
 * Runs checks that share one launched app, then closes it. An exception ends the run and is
 * reported as one failed check named after `name`, because the checks that follow depend on the
 * state the earlier ones built.
 */
export async function withApp(name, h, run) {
  try {
    await run(h);
  } catch (e) {
    check(`${name} completed`, false, e.stack ?? String(e));
  } finally {
    await h.app.close();
  }
}
