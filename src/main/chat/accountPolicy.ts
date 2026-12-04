import type { Account, Provider } from '@shared/types';

export interface PolicyInput {
  accounts: Account[];
  provider: Provider;
  /** The account picked for this turn (or the conversation default). Tried first if eligible. */
  preferredAccountId: string | null;
  now: number;
  /** Current budget-period spend in USD. */
  spend(accountId: string): number;
  hasSecret(accountId: string): boolean;
}

export interface PolicyResult {
  candidates: Account[];
  skipped: { accountId: string; reason: string }[];
}

/**
 * Ordered failover candidates for one turn: the preferred account first (if eligible),
 * then subscriptions (cli) by priority, then API keys by priority. Failover stays within
 * the requested provider id so the chosen model remains valid. Accounts in cooldown, over
 * budget, disabled (or whose provider is disabled), or missing credentials are skipped
 * with a recorded reason.
 */
export function orderCandidates(input: PolicyInput): PolicyResult {
  const skipped: PolicyResult['skipped'] = [];
  const eligible: Account[] = [];
  for (const a of input.accounts) {
    if (a.provider !== input.provider) continue;
    const reason = ineligibility(a, input);
    if (reason) skipped.push({ accountId: a.id, reason });
    else eligible.push(a);
  }
  eligible.sort((x, y) => kindRank(x) - kindRank(y) || x.priority - y.priority || x.createdAt - y.createdAt);
  const preferred = eligible.findIndex((a) => a.id === input.preferredAccountId);
  if (preferred > 0) eligible.unshift(...eligible.splice(preferred, 1));
  return { candidates: eligible, skipped };
}

function kindRank(a: Account): number {
  return a.kind === 'cli' ? 0 : 1;
}

function ineligibility(a: Account, input: PolicyInput): string | null {
  if (!a.enabled) return 'disabled';
  if (!a.providerEnabled) return 'provider disabled';
  if (a.cooldownUntil && a.cooldownUntil > input.now) {
    return `cooldown until ${new Date(a.cooldownUntil).toLocaleTimeString()}${a.cooldownReason ? ` (${a.cooldownReason})` : ''}`;
  }
  if (a.budgetUsd !== null && input.spend(a.id) >= a.budgetUsd) return 'over budget';
  // User-added providers may be keyless (e.g. local Ollama); builtin ones need a key.
  if (a.kind === 'api' && a.providerBuiltin && !input.hasSecret(a.id)) return 'no API key';
  return null;
}
