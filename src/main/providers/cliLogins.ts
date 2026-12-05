import { rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import type { Account } from '@shared/types';

/** The folders under the data folder that hold the logins Brian made, one subfolder per account. */
export const LOGIN_FOLDERS = { anthropic: 'claude-accounts', openai: 'codex-accounts' } as const;

/**
 * The login folder Brian made for a subscription account (an isolated login): a folder directly
 * inside Brian's own folder of logins. Null for an API-key account, and for an account that uses a
 * folder of yours: the tool's default login, or a folder you named somewhere else. Those are never
 * signed out or deleted by Brian.
 */
export function managedLoginDir(account: Pick<Account, 'id' | 'kind' | 'family' | 'config'>, userDataDir: string): string | null {
  if (account.kind !== 'cli' || account.config.configDir === null) return null;
  const parent = resolve(userDataDir, LOGIN_FOLDERS[account.family]);
  // The folder is recorded on the account when it is made; an account without one gets the same place.
  const dir = resolve(account.config.configDir || join(parent, account.id));
  return dirname(dir) === parent ? dir : null;
}

/**
 * Removes the login Brian made for an account: the tool's own logout first (Claude Code keeps the
 * login in the Keychain, so deleting the folder alone would leave it), then the folder. Returns the
 * folder removed, or null when the account has none of Brian's.
 */
export async function removeCliLogin(
  account: Pick<Account, 'id' | 'kind' | 'family' | 'config'>,
  d: { userDataDir: string; logout(account: Pick<Account, 'id' | 'kind' | 'family' | 'config'>): Promise<void> },
): Promise<string | null> {
  const dir = managedLoginDir(account, d.userDataDir);
  if (!dir) return null;
  await d.logout(account).catch(() => {});
  await rm(dir, { recursive: true, force: true });
  return dir;
}

/** Removes every login Brian made, and the folders left behind by accounts deleted earlier. */
export async function removeAllCliLogins(
  accounts: Pick<Account, 'id' | 'kind' | 'family' | 'config'>[],
  d: Parameters<typeof removeCliLogin>[1],
): Promise<void> {
  for (const a of accounts) await removeCliLogin(a, d);
  for (const folder of Object.values(LOGIN_FOLDERS)) await rm(join(d.userDataDir, folder), { recursive: true, force: true });
}
