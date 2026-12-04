import type { Account, BudgetPeriod, ModelInfo, UsageReport, UsageEventRow } from '@shared/types';

/** Start of the current budget period in local time: midnight, Monday, or the 1st. */
export function periodStart(period: BudgetPeriod, now: number): number {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  if (period === 'week') d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  if (period === 'month') d.setDate(1);
  return d.getTime();
}

/** Maps a served model id like `claude-haiku-4-5-20251001` onto a known model row. */
export function resolveModel(id: string | null | undefined, lookup: (id: string) => ModelInfo | null): ModelInfo | null {
  if (!id) return null;
  return lookup(id) ?? lookup(id.replace(/-\d{8}$/, '')) ?? null;
}

/**
 * Turn cost. CLI-reported cost wins (claude's total_cost_usd, API-equivalent for
 * subscriptions); otherwise tokens × models table: 'computed' for API accounts,
 * 'estimated' for subscriptions (notional). Unknown prices record 0 as 'unpriced'.
 */
export function computeCost(
  usage: UsageReport,
  model: ModelInfo | null,
  account: Pick<Account, 'kind'>,
): { costUsd: number; costSource: UsageEventRow['costSource'] } {
  if (typeof usage.reportedCostUsd === 'number') return { costUsd: usage.reportedCostUsd, costSource: 'reported' };
  if (!model || model.inPrice === null || model.outPrice === null) return { costUsd: 0, costSource: 'unpriced' };
  const cost =
    (usage.input * model.inPrice +
      usage.output * model.outPrice +
      usage.cacheRead * (model.cacheReadPrice ?? model.inPrice) +
      usage.cacheWrite * (model.cacheWritePrice ?? model.inPrice)) /
    1_000_000;
  return { costUsd: cost, costSource: account.kind === 'api' ? 'computed' : 'estimated' };
}

export type BudgetLevel = 'ok' | 'warn' | 'exceeded';

export function budgetLevel(spend: number, budget: number | null, threshold: number): BudgetLevel {
  if (budget === null || budget <= 0) return 'ok';
  if (spend >= budget) return 'exceeded';
  if (spend >= budget * threshold) return 'warn';
  return 'ok';
}

/** USD for notification text: cents normally, 4 decimals below one cent. */
export function formatUsd(n: number): string {
  return Math.abs(n) > 0 && Math.abs(n) < 0.01 ? `$${n.toFixed(4)}` : `$${n.toFixed(2)}`;
}
