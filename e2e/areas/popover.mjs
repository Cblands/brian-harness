import { join } from 'node:path';
import { check } from '../lib/check.mjs';
import { openPopover } from '../lib/ui.mjs';
import { sleep } from '../lib/wait.mjs';

/**
 * A window Brian did not make, showing Brian's page with Brian's bridge and a channel list of its
 * own choosing. The bridge lets the call through; the main process must not answer it.
 */
async function foreignWindow(app) {
  await app.evaluate(async ({ BrowserWindow }) => {
    const { paths } = globalThis.__harnessTest;
    const w = new BrowserWindow({
      show: false,
      webPreferences: { preload: paths.preload, sandbox: true, additionalArguments: ['--brian-channels=inbox:count'] },
    });
    await w.loadFile(paths.rendererFile, { hash: 'foreign' });
  });
  const foreign = app.windows().find((w) => w.url().includes('#foreign'));
  const answer = foreign
    ? await foreign.evaluate(() =>
        window.harness.invoke('inbox:count').then(
          () => 'answered',
          (e) => String(e.message ?? e),
        ),
      )
    : 'window not found';
  check(
    "a window Brian did not make gets no answer, even with Brian's page, its bridge and a channel list",
    /not called from one of Brian's windows/.test(answer),
    answer,
  );
  await foreign?.close();
}

/** The tray popover renders. */
export async function popover({ app, outDir }) {
  await foreignWindow(app);
  await openPopover(app);
  const pop = app.windows().find((w) => w.url().includes('#popover'));
  if (!pop) return check('popover renders', false, 'window not found');
  await sleep(800);
  await pop.screenshot({ path: join(outDir, 'popover.png') });
  check('popover renders', (await pop.locator('text=Attention').count()) > 0);
  // Its start-up loads go through the short list of channels the popover may call; a missing one shows as an error.
  check(
    'the popover loads everything it shows through the channels it is allowed',
    (await pop.locator('.toast.error').count()) === 0,
    (await pop.locator('.toast').allTextContents()).join(' | '),
  );
}
