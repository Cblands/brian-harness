import { check } from '../lib/check.mjs';
import { sleep } from '../lib/wait.mjs';

/**
 * Usage sync against the CLIs' default logins: reads local login state and the Codex session
 * log. It makes no model call unless --live.
 */
export async function usageSync({ invoke, shot, nav, tab, flags }) {
  // Claude Code 2.1.284+ no longer prints limits in /usage; an idle account is checked with one tiny
  // Haiku turn. The default suite makes no model calls, so that check is off unless --live.
  await invoke('settings:setGeneral', { claudeUsageProbe: flags.live });
  const claudeAcct = await invoke('accounts:create', { provider: 'anthropic', kind: 'cli', label: 'Claude (default login)', configDir: null });
  const codexAcct = await invoke('accounts:create', { provider: 'openai', kind: 'cli', label: 'ChatGPT (default login)', configDir: null });
  const synced = await invoke('usage:sync');
  const accts = await invoke('accounts:list');
  const cView = accts.find((x) => x.id === claudeAcct.id);
  const xView = accts.find((x) => x.id === codexAcct.id);
  const cWindows = cView.windows.filter((w) => w.source === 'sync' && w.remaining !== null);
  check(
    flags.live
      ? 'usage sync reads Claude plan limits (a tiny Haiku turn for an idle account)'
      : "usage sync reads Claude plan limits, or says the idle-account check is off (this Claude Code doesn't print them in /usage)",
    (cView.usageSync?.status === 'ok' && cWindows.some((w) => w.kind === 'five_hour') && cWindows.some((w) => w.kind === 'seven_day')) ||
      (!flags.live && cView.usageSync?.status === 'no_data' && /idle-account check is off/.test(cView.usageSync.detail ?? '')),
    cWindows.map((w) => `${w.label} ${Math.round((1 - w.remaining) * 100)}%`).join(', ') || `${cView.usageSync?.status}: ${cView.usageSync?.detail}`,
  );
  check(
    'usage sync reads Codex limits from its session log',
    xView.usageSync?.status === 'ok' ? xView.windows.some((w) => w.source === 'sync') : xView.usageSync?.status === 'no_data',
    xView.usageSync?.status === 'ok'
      ? `${xView.windows.map((w) => `${w.label} ${Math.round((1 - w.remaining) * 100)}%`).join(', ')} (as of ${new Date(xView.usageSync.asOf).toLocaleString()})`
      : `${xView.usageSync?.status}: ${xView.usageSync?.detail}`,
  );
  check('sync covers every enabled account', synced.length === accts.filter((a) => a.enabled).length, `${synced.length} synced`);
  await nav('Usage');
  await sleep(600);
  await shot('usage-limits');
  await nav('Settings');
  await tab('Accounts');
  await sleep(400);
  await shot('settings-accounts-limits');
}
