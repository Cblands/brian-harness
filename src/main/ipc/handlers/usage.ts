import type { UsageAccountSummary } from '@shared/types';
import type { usageRequests } from '@shared/ipc/usage';
import { periodStart } from '../../usage/usage';
import type { AreaHandlers, HandlerDeps } from './deps';

export function usageHandlers(d: HandlerDeps) {
  const { repos } = d;

  return {
    'usage:sync': async (r) => {
      const out = r?.accountId ? [await d.usageSync.syncAccount(r.accountId)] : await d.usageSync.syncAll();
      d.changed('accounts');
      d.changed('usage');
      return out;
    },
    'usage:summary': (r) => {
      const now = Date.now();
      const since = periodStart(r.period, now);
      const accounts: UsageAccountSummary[] = repos.accounts.list().map((a) => {
        const budgetStart = periodStart(a.budgetPeriod, now);
        return {
          accountId: a.id,
          label: a.label,
          provider: a.provider,
          kind: a.kind,
          budgetUsd: a.budgetUsd,
          budgetPeriod: a.budgetPeriod,
          periodSpendUsd: repos.usage.spendSince(a.id, budgetStart),
          ...repos.usage.accountTotals(a.id, since),
          cooldownUntil: a.cooldownUntil && a.cooldownUntil > now ? a.cooldownUntil : null,
        };
      });
      return { since, accounts, models: repos.usage.byModel(since), recent: repos.usage.recent(50) };
    },
  } satisfies AreaHandlers<typeof usageRequests>;
}
