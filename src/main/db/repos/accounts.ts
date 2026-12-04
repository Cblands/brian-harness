import { ulid } from 'ulid';
import type { Account, AccountConfig, AccountKind, AccountRecord, BudgetPeriod, Provider, ProviderFamily, RateLimitWindow } from '@shared/types';
import type { DB } from '../db';
import { bool, num, str, type Row } from './row';

function toAccount(r: Row): Account {
  return {
    id: String(r.id),
    provider: r.provider as Provider,
    kind: r.kind as AccountKind,
    label: String(r.label),
    config: JSON.parse(String(r.config_json)) as AccountConfig,
    enabled: bool(r.enabled),
    priority: Number(r.priority),
    cooldownUntil: num(r.cooldown_until),
    cooldownReason: str(r.cooldown_reason),
    budgetUsd: num(r.budget_usd_period),
    budgetPeriod: r.budget_period as BudgetPeriod,
    createdAt: Number(r.created_at),
    family: r.p_family as ProviderFamily,
    providerBaseUrl: str(r.p_base_url),
    providerBuiltin: bool(r.p_builtin),
    providerEnabled: bool(r.p_enabled),
  };
}

function toWindow(r: Row): RateLimitWindow {
  return {
    accountId: String(r.account_id),
    kind: String(r.kind),
    resetsAt: num(r.resets_at),
    remaining: num(r.remaining),
    status: str(r.status),
    updatedAt: Number(r.updated_at),
  };
}

export function createAccountsRepo(db: DB) {
  const ACCOUNT_SELECT = `SELECT a.*, p.family AS p_family, p.base_url AS p_base_url, p.builtin AS p_builtin, p.enabled AS p_enabled
    FROM accounts a JOIN providers p ON p.id = a.provider`;

  const accounts = {
    list(): Account[] {
      return (db.prepare(`${ACCOUNT_SELECT} ORDER BY a.kind DESC, a.priority ASC, a.created_at ASC`).all() as Row[]).map(toAccount);
    },
    get(id: string): Account | null {
      const r = db.prepare(`${ACCOUNT_SELECT} WHERE a.id = ?`).get(id) as Row | undefined;
      return r ? toAccount(r) : null;
    },
    create(input: { provider: Provider; kind: AccountKind; label: string; config: AccountConfig; id?: string }): Account {
      const id = input.id ?? ulid();
      const maxPriority = (db.prepare('SELECT COALESCE(MAX(priority), 0) AS p FROM accounts WHERE kind = ?').get(input.kind) as { p: number }).p;
      db.prepare(
        `INSERT INTO accounts (id, provider, kind, label, config_json, priority, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).run(id, input.provider, input.kind, input.label, JSON.stringify(input.config), maxPriority + 10, Date.now());
      return this.get(id)!;
    },
    update(id: string, patch: Partial<Pick<AccountRecord, 'label' | 'enabled' | 'priority' | 'budgetUsd' | 'budgetPeriod' | 'config'>>): Account {
      const cur = this.get(id);
      if (!cur) throw new Error(`Unknown account ${id}`);
      const next = { ...cur, ...patch };
      db.prepare(
        `UPDATE accounts SET label = ?, enabled = ?, priority = ?, budget_usd_period = ?, budget_period = ?, config_json = ?
         WHERE id = ?`,
      ).run(next.label, next.enabled ? 1 : 0, next.priority, next.budgetUsd, next.budgetPeriod, JSON.stringify(next.config), id);
      return this.get(id)!;
    },
    setCooldown(id: string, until: number | null, reason: string | null): void {
      db.prepare('UPDATE accounts SET cooldown_until = ?, cooldown_reason = ? WHERE id = ?').run(until, reason, id);
    },
    reorder(ids: string[]): void {
      const stmt = db.prepare('UPDATE accounts SET priority = ? WHERE id = ?');
      db.transaction(() => ids.forEach((id, i) => stmt.run((i + 1) * 10, id)))();
    },
    delete(id: string): void {
      db.prepare('DELETE FROM accounts WHERE id = ?').run(id);
    },
  };

  const secrets = {
    get(accountId: string): Buffer | null {
      const r = db.prepare('SELECT ciphertext FROM secrets WHERE account_id = ?').get(accountId) as { ciphertext: Buffer } | undefined;
      return r?.ciphertext ?? null;
    },
    set(accountId: string, ciphertext: Buffer): void {
      db.prepare('INSERT INTO secrets (account_id, ciphertext) VALUES (?, ?) ON CONFLICT (account_id) DO UPDATE SET ciphertext = excluded.ciphertext').run(
        accountId,
        ciphertext,
      );
    },
    has(accountId: string): boolean {
      return !!db.prepare('SELECT 1 FROM secrets WHERE account_id = ?').get(accountId);
    },
  };

  const rateLimits = {
    /**
     * From a live stream event. Stream events carry a status and reset time but usually no
     * utilization, so a known `remaining` is kept while the window (reset time) is the same.
     */
    upsertFromStream(w: Pick<RateLimitWindow, 'accountId' | 'kind' | 'resetsAt' | 'remaining' | 'status'>): void {
      db.prepare(
        `INSERT INTO rate_limit_windows (account_id, kind, resets_at, remaining, status, updated_at)
         VALUES (@accountId, @kind, @resetsAt, @remaining, @status, @now)
         ON CONFLICT (account_id, kind) DO UPDATE SET
           remaining = CASE WHEN excluded.remaining IS NULL AND rate_limit_windows.resets_at IS excluded.resets_at
                            THEN rate_limit_windows.remaining ELSE excluded.remaining END,
           resets_at = excluded.resets_at, status = excluded.status, updated_at = excluded.updated_at`,
      ).run({ ...w, now: Date.now() });
    },
    forAccount(accountId: string): RateLimitWindow[] {
      return (db.prepare('SELECT * FROM rate_limit_windows WHERE account_id = ? ORDER BY kind').all(accountId) as Row[]).map(toWindow);
    },
  };

  return { accounts, secrets, rateLimits };
}
