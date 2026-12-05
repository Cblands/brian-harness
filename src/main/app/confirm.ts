import { dialog, type BrowserWindow } from 'electron';
import { testing } from '../platform/testMode';
import type { Confirm, Confirmation } from '../platform/confirm';

/**
 * Asks in a macOS dialog owned by the main process. It is attached to the main window when that is
 * the window in front (a call from the popover gets a dialog of its own), and Cancel is the default
 * button, so Return never goes ahead.
 *
 * Test runs (BRIAN_TEST=1) have nobody to click: the question is recorded and answered from
 * `answer`, which the smoke suite reads and sets through the test hooks.
 */
export function createConfirm(d: { focusedMain(): BrowserWindow | null }): {
  confirm: Confirm;
  asked: (Confirmation & { at: number })[];
  answer: { yes: boolean };
} {
  const asked: (Confirmation & { at: number })[] = [];
  const answer = { yes: true };
  const confirm: Confirm = async (c) => {
    if (testing()) {
      asked.push({ ...c, at: Date.now() });
      return answer.yes;
    }
    const options = { type: 'warning' as const, message: c.message, detail: c.detail, buttons: [c.decline ?? 'Cancel', c.action], defaultId: 0, cancelId: 0 };
    const parent = d.focusedMain();
    const r = parent ? await dialog.showMessageBox(parent, options) : await dialog.showMessageBox(options);
    return r.response === 1;
  };
  return { confirm, asked, answer };
}

export type ConfirmService = ReturnType<typeof createConfirm>;
