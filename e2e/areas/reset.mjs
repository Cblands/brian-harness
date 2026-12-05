import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { check } from '../lib/check.mjs';
import { errText } from '../lib/ipc.mjs';
import { openPopover } from '../lib/ui.mjs';
import { sleep } from '../lib/wait.mjs';

/** Full reset: refused from the popover, both dialogs, restart into an emptied folder, a foreign marker refused. */
export async function reset({ outDir, launch, mock }) {
  const prof = join(outDir, 'profile-reset');
  const env = { BRIAN_NO_RELAUNCH: '1' };
  const ownClaude = join(homedir(), '.claude');
  const hadOwnClaude = existsSync(ownClaude);
  let h = await launch(prof, { wipe: true, env });
  try {
    const { page, invoke, app, shot } = h;
    // Something of everything: accounts (one with an isolated login folder), a chat, attachments, a worktree, a stray file.
    await invoke('providers:create', { id: 'mockai', label: 'MockAI', family: 'openai', baseUrl: mock.base });
    await invoke('accounts:create', { provider: 'mockai', kind: 'api', label: 'MockAI (keyless)' });
    const cli = await invoke('accounts:create', { provider: 'anthropic', kind: 'cli', label: 'Claude (isolated)' });
    mkdirSync(cli.config.configDir, { recursive: true });
    writeFileSync(join(cli.config.configDir, '.claude.json'), '{}');
    mkdirSync(join(prof, 'attachments', 'c1'), { recursive: true });
    writeFileSync(join(prof, 'attachments', 'c1', 'file.txt'), 'x');
    mkdirSync(join(prof, 'worktrees', 'w1'), { recursive: true });
    writeFileSync(join(prof, 'sentinel.txt'), 'should go');
    await invoke('conversations:create', {});
    // Never from the tray popover, and never without the typed word.
    await openPopover(app);
    await sleep(600);
    const pop = app.windows().find((w) => w.url().includes('#popover'));
    const fromPopover = await pop.evaluate(() =>
      window.harness.invoke('app:reset', { confirm: 'RESET' }).then(
        () => 'accepted',
        (e) => String(e.message ?? e),
      ),
    );
    const clearFromPopover = await pop.evaluate(() =>
      window.harness.invoke('data:clear', { what: 'chats', confirm: 'CLEAR' }).then(
        () => 'accepted',
        (e) => String(e.message ?? e),
      ),
    );
    const noWord = await invoke('app:reset', { confirm: 'reset' }).then(() => 'accepted', errText);
    check(
      'reset: refused from the tray popover and without the typed word',
      /app:reset is not available in this window/.test(fromPopover) &&
        /data:clear is not available in this window/.test(clearFromPopover) &&
        /Invalid app:reset payload/.test(noWord) &&
        !existsSync(join(prof, '.reset-requested')),
      `${fromPopover} | ${clearFromPopover} | ${noWord.split('\n')[0]}`,
    );
    await h.nav('Settings');
    await h.tab('General');
    await page.getByRole('button', { name: 'Reset Brian completely…' }).click();
    const d1 = page.getByTestId('reset-step-1');
    const lists = `${await d1.getByTestId('reset-deleted').textContent()} | ${await d1.getByTestId('reset-kept').textContent()}`;
    await shot('reset-step-1');
    await d1.getByRole('button', { name: 'Continue' }).click();
    const d2 = page.getByTestId('reset-step-2');
    const go = d2.getByRole('button', { name: 'Reset and restart' });
    const disabledAtFirst = await go.isDisabled();
    await d2.getByLabel('Type RESET to confirm').fill('RESET');
    await sleep(300);
    const disabledTyped = await go.isDisabled();
    const countdown = (await d2.getByTestId('reset-countdown').textContent()) ?? '';
    await shot('reset-step-2');
    await sleep(5200);
    const enabledAfter = !(await go.isDisabled());
    check(
      'reset: lists what is deleted and kept; Reset and restart stays disabled until RESET is typed and 5 s have passed',
      /database/.test(lists) && /~\/\.claude/.test(lists) && disabledAtFirst && disabledTyped && /Available in \d s/.test(countdown) && enabledAfter,
      `${disabledAtFirst} ${disabledTyped} "${countdown}" ${enabledAfter}`,
    );
    // Keep the process handle: once the app has quit, Playwright may already have dropped its side of it.
    const proc = app.process();
    const closed = new Promise((r) => proc.once('exit', r));
    await go.click();
    await Promise.race([closed, sleep(15_000)]);
    check('reset: the app quits after writing the marker', existsSync(join(prof, '.reset-requested')) && proc.exitCode !== null, String(proc.exitCode));
  } catch (e) {
    check('reset (request) completed', false, e.stack ?? String(e));
    await h.app.close().catch(() => {});
  }
  // The restart: the folder is emptied before the database opens, then the wizard opens on a fresh database.
  h = await launch(prof, { onboarding: true, env });
  try {
    const { page, invoke } = h;
    await sleep(900);
    const entries = readdirSync(prof).sort();
    const brianData = ['claude-accounts', 'codex-accounts', 'attachments', 'worktrees', 'sentinel.txt', '.reset-requested'].filter((x) => entries.includes(x));
    check(
      'reset: after the restart the folder holds a fresh database and none of the old data (isolated CLI logins gone); the wizard opens',
      !brianData.length &&
        entries.includes('harness.db') &&
        (await invoke('accounts:list')).length === 0 &&
        (await page.getByTestId('onboarding').getAttribute('data-step')) === 'welcome',
      entries.join(', '),
    );
    check('reset: your own ~/.claude is untouched', existsSync(ownClaude) === hadOwnClaude, `${hadOwnClaude} → ${existsSync(ownClaude)}`);
    await invoke('providers:create', { id: 'mockai', label: 'MockAI', family: 'openai', baseUrl: mock.base });
    await invoke('accounts:create', { provider: 'mockai', kind: 'api', label: 'Kept' });
  } catch (e) {
    check('reset (restart) completed', false, e.stack ?? String(e));
  } finally {
    await h.app.close();
  }
  // A marker that names another folder is ignored and deleted; neither folder loses anything.
  const other = join(outDir, 'reset-foreign');
  rmSync(other, { recursive: true, force: true });
  mkdirSync(other, { recursive: true });
  writeFileSync(join(other, 'precious.txt'), 'keep');
  writeFileSync(join(prof, '.reset-requested'), JSON.stringify({ version: 1, nonce: 'b'.repeat(32), path: other, requestedAt: Date.now() }));
  h = await launch(prof, { env });
  try {
    await sleep(800);
    const accounts = await h.invoke('accounts:list');
    check(
      'reset: a marker with a foreign path is ignored and deleted (nothing removed anywhere)',
      !existsSync(join(prof, '.reset-requested')) && accounts.some((a) => a.label === 'Kept') && existsSync(join(other, 'precious.txt')),
      `${accounts.map((a) => a.label).join(', ')}`,
    );
  } catch (e) {
    check('reset (foreign marker) completed', false, e.stack ?? String(e));
  } finally {
    await h.app.close();
  }
}
