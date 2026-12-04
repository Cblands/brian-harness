import type { Provider, ProviderFamily } from './providers';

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
  /** Joined from providers (read-only). */
  family: ProviderFamily;
  providerBaseUrl: string | null;
  providerBuiltin: boolean;
  providerEnabled: boolean;
}

/** Account fields that are stored (the joined provider fields are derived). */
export type AccountRecord = Omit<Account, 'family' | 'providerBaseUrl' | 'providerBuiltin' | 'providerEnabled'>;

export type LoginState =
  | { status: 'logged_in'; detail?: string }
  | { status: 'logged_out'; detail?: string }
  | { status: 'unavailable'; detail: string }
  | { status: 'unknown'; detail?: string };

export interface AccountView extends Account {
  hasSecret: boolean;
  hasAdminKey: boolean;
  windows: RateLimitWindow[];
  usageSync: UsageSyncInfo | null;
  login: LoginState;
  /** Spend in the current budget period (USD). */
  periodSpendUsd: number;
}

export interface RateLimitWindow {
  accountId: string;
  /** five_hour | seven_day | seven_day_<model> | window_<n>m */
  kind: string;
  /** Human name, e.g. "Week (Fable)". Null for windows seen only in stream events. */
  label: string | null;
  resetsAt: number | null;
  /** Fraction of the window left, 0..1. Null when only a status is known. */
  remaining: number | null;
  status: string | null;
  source: 'stream' | 'sync' | null;
  updatedAt: number;
}

export interface UsageSyncInfo {
  accountId: string;
  syncedAt: number;
  status: 'ok' | 'error' | 'unsupported' | 'no_data';
  detail: string | null;
  /** When the provider data was observed (Codex: the account's last turn). */
  asOf: number | null;
  /** Provider-reported organization spend (all keys) since orgSpendSince; needs an admin key. */
  orgSpendUsd: number | null;
  orgSpendSince: number | null;
}
