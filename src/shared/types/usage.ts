import type { AccountKind, BudgetPeriod } from './accounts';
import type { Provider } from './providers';

export interface UsageReport {
  /** Uncached input tokens (normalised across providers). */
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  /** Cost reported by the backend itself (claude CLI total_cost_usd). */
  reportedCostUsd?: number;
}

export interface UsageAccountSummary {
  accountId: string;
  label: string;
  provider: Provider;
  kind: AccountKind;
  budgetUsd: number | null;
  budgetPeriod: BudgetPeriod;
  periodSpendUsd: number;
  turns: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  costBySource: Record<string, number>;
  cooldownUntil: number | null;
}

export interface UsageModelSummary {
  modelId: string;
  turns: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  costUsd: number;
}

export interface UsageEventRow {
  id: string;
  messageId: string | null;
  conversationId: string | null;
  accountId: string | null;
  modelId: string | null;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  costUsd: number;
  costSource: 'reported' | 'computed' | 'estimated' | 'unpriced';
  createdAt: number;
}

export interface UsageSummary {
  since: number;
  accounts: UsageAccountSummary[];
  models: UsageModelSummary[];
  recent: UsageEventRow[];
}
