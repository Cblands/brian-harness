// Small helpers for driving the windows.
import { sleep } from './wait.mjs';

/** Opens a PR row's "Actions ▾" menu and picks an item (name: string prefix or RegExp). */
export async function pick(page, row, name) {
  await row.getByRole('button', { name: /^Actions/ }).click();
  await page
    .getByRole('menuitem', { name: typeof name === 'string' ? new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`) : name })
    .first()
    .click();
}

/** Picks an account/model in the row's "… with…" dialog and starts. */
export async function startWith(page, row, item, accountId, modelKey) {
  await pick(page, row, item);
  const dlg = row.getByRole('dialog');
  await dlg.locator('select').nth(0).selectOption(accountId);
  await dlg.locator('select').nth(1).selectOption(modelKey);
  await dlg.getByRole('button', { name: 'Start' }).click();
}

/**
 * Opens the tray popover's page in a hidden window (the tray itself cannot be clicked from a
 * test). Find it afterwards with app.windows(): its URL ends in #popover.
 */
export async function openPopover(app) {
  await app.evaluate(() => globalThis.__harnessTest.openPopover());
  for (let i = 0; i < 50 && !app.windows().some((w) => w.url().includes('#popover')); i++) await sleep(100);
}
