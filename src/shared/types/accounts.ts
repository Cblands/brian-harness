import type { Provider } from './providers';

export type AccountKind = 'api' | 'cli';
export type BudgetPeriod = 'day' | 'week' | 'month';

export interface AccountConfig {
  /**
   * CLI accounts: CLAUDE_CONFIG_DIR / CODEX_HOME. `null` means the CLI's own default
   * (~/.claude or ~/.codex) so an existing login works without re-authenticating.
   * Undefined on creation means "allocate <userData>/{claude,codex}-accounts/<id>".
   */
  configDir?: string | null;
  /** API accounts: optional base URL override. */
  baseUrl?: string;
}

export interface Account {
  id: string;
  provider: Provider;
  kind: AccountKind;
  label: string;
  config: AccountConfig;
  enabled: boolean;
  /** Lower runs first within its kind; subscriptions (cli) always precede API keys. */
  priority: number;
  cooldownUntil: number | null;
  cooldownReason: string | null;
  budgetUsd: number | null;
  budgetPeriod: BudgetPeriod;
  createdAt: number;
}
