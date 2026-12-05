import { execFile } from 'node:child_process';
import type { Account, AccountView, LoginState } from '@shared/types';
import type { Repos } from '../db/repos/index';
import type { BackendRegistry } from '../backends/registry';
import { cliConfigDir, type BackendContext } from '../backends/types';
import { removeAllCliLogins, removeCliLogin } from './cliLogins';
import type { KeychainSecrets } from './secrets';
import type { AdminKeys } from '../usage/usageSync';
import { periodStart } from '../usage/usage';

/** Account views, login-state cache, and the Terminal login launcher. */
export class AccountsService {
  private readonly login = new Map<string, LoginState>();
  private readonly inflight = new Map<string, Promise<LoginState>>();

  constructor(
    private readonly repos: Repos,
    private readonly registry: BackendRegistry,
    private readonly secrets: KeychainSecrets,
    private readonly adminKeys: AdminKeys,
    private readonly ctx: BackendContext,
    private readonly onChanged: () => void,
  ) {}

  view(a: Account): AccountView {
    return {
      ...a,
      hasSecret: this.secrets.has(a.id),
      hasAdminKey: this.adminKeys.has(a.id),
      windows: this.repos.rateLimits.forAccount(a.id),
      usageSync: this.repos.usageSync.get(a.id),
      login: this.login.get(a.id) ?? { status: 'unknown' },
      periodSpendUsd: this.repos.usage.spendSince(a.id, periodStart(a.budgetPeriod, Date.now())),
    };
  }

  list(): AccountView[] {
    const accounts = this.repos.accounts.list();
    // Login checks spawn CLIs / hit APIs; do them in the background and push a refresh.
    for (const a of accounts) if (!this.login.has(a.id)) void this.refreshLogin(a.id, true);
    return accounts.map((a) => this.view(a));
  }

  /** Concurrent callers share one check, so an explicit refresh never sees a stale 'unknown'. */
  refreshLogin(id: string, notify = false): Promise<LoginState> {
    const pending = this.inflight.get(id);
    if (pending) return pending;
    const a = this.repos.accounts.get(id);
    if (!a) return Promise.reject(new Error('Unknown account'));
    const secret = a.kind === 'api' ? this.secrets.get(id) : null;
    const check = this.registry
      .forAccount(a)
      .loginState(a, secret)
      .catch((err: unknown): LoginState => ({ status: 'unknown', detail: err instanceof Error ? err.message : String(err) }))
      .then((state) => {
        this.login.set(id, state);
        if (notify) this.onChanged();
        return state;
      })
      .finally(() => this.inflight.delete(id));
    this.inflight.set(id, check);
    return check;
  }

  forgetLogin(id: string): void {
    this.login.delete(id);
  }

  private get logins() {
    return {
      userDataDir: this.ctx.userDataDir,
      logout: async (a: Pick<Account, 'family' | 'kind'>) => this.registry.forAccount(a as Account).logout?.(a as Account),
    };
  }

  /** A deleted account's login: signed out with the tool and its folder removed, when the folder is one Brian made. */
  async removeLogin(account: Account): Promise<void> {
    this.login.delete(account.id);
    await removeCliLogin(account, this.logins);
  }

  /** Forget all credentials: every login Brian made is signed out and removed. A login of your own (the tool's default) is left alone. */
  async removeAllLogins(): Promise<void> {
    this.login.clear();
    await removeAllCliLogins(this.repos.accounts.list(), this.logins);
    this.onChanged();
  }

  /** Provider base URL/enabled changes can flip every account on it. */
  forgetAllLogins(): void {
    this.login.clear();
  }

  /** Opens Terminal with the account's isolated config env and runs the CLI's login flow. */
  async openLoginTerminal(id: string): Promise<void> {
    const a = this.repos.accounts.get(id);
    if (!a) throw new Error('Unknown account');
    if (a.kind !== 'cli') throw new Error('API accounts authenticate with a key, not a login');
    const dir = cliConfigDir(a, this.ctx);
    const envVar = a.family === 'anthropic' ? 'CLAUDE_CONFIG_DIR' : 'CODEX_HOME';
    const login = a.family === 'anthropic' ? 'claude auth login' : 'codex login';
    const script = [
      `echo ${shq(`Brian: logging in "${a.label}"${dir ? ` (${envVar}=${dir})` : ' (default config)'}`)}`,
      dir ? `mkdir -p ${shq(dir)} && export ${envVar}=${shq(dir)}` : `unset ${envVar}`,
      login,
    ].join('; ');
    await new Promise<void>((resolve, reject) => {
      execFile('osascript', ['-e', 'tell application "Terminal"', '-e', 'activate', '-e', `do script "${appleEscape(script)}"`, '-e', 'end tell'], (err) =>
        err ? reject(err) : resolve(),
      );
    });
    this.login.delete(id);
  }
}

/** POSIX single-quote escaping. */
export function shq(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

/** Escape for an AppleScript double-quoted string literal. */
export function appleEscape(s: string): string {
  return s.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}
