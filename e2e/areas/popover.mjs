import { join } from 'node:path';
import { check } from '../lib/check.mjs';
import { openPopover } from '../lib/ui.mjs';
import { sleep } from '../lib/wait.mjs';

/** The tray popover renders. */
export async function popover({ app, outDir }) {
  await openPopover(app);
  const pop = app.windows().find((w) => w.url().includes('#popover'));
  if (!pop) return check('popover renders', false, 'window not found');
  await sleep(800);
  await pop.screenshot({ path: join(outDir, 'popover.png') });
  check('popover renders', (await pop.locator('text=Attention').count()) > 0);
}
