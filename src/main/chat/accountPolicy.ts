import type { Account, Provider, RateLimitWindow } from '@shared/types';
import { worstWindow } from '../usage/planUsage';

export interface PolicyInput {
  accounts: Account[];
  provider: Provider;
  /** The account picked for this turn (or the conversation default). Tried first if eligible. */
  preferredAccountId: string | null;
  now: number;
  /** Current budget-period spend in USD. */
  spend(accountId: string): number;
  hasSecret(accountId: string): boolean;
  /** Known plan windows per account (synced and live). Optional: no data = no limit checks. */
  windows?(accountId: string): RateLimitWindow[];
  /** Model the turn will use (per-model windows only apply to their model). */
  modelId?: string | null;
  /** Skip subscriptions at or above this fraction of an applicable limit. Default 0.95. */
  limitThreshold?: number;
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
 * with a recorded reason. Subscriptions at or above `limitThreshold` of an applicable plan
 * window are skipped too, and subscriptions are ordered by headroom (most first), then by
 * priority. Accounts without limit data count as full headroom.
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
  const headroom = new Map(eligible.map((a) => [a.id, a.kind === 'cli' ? 1 - (usedFraction(a, input) ?? 0) : 1]));
  eligible.sort(
    (x, y) =>
      kindRank(x) - kindRank(y) ||
      // Round to whole percents so near-equal accounts keep the user's order.
      Math.round(headroom.get(y.id)! * 100) - Math.round(headroom.get(x.id)! * 100) ||
      x.priority - y.priority ||
      x.createdAt - y.createdAt,
  );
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
  if (a.kind === 'cli' && input.windows) {
    const { used, window } = worstWindow(input.windows(a.id), input.modelId ?? null, input.now);
    const threshold = input.limitThreshold ?? 0.95;
    if (used !== null && window && used >= threshold) {
      const reset = window.resetsAt ? `, resets ${new Date(window.resetsAt).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })}` : '';
      return `${window.label ?? window.kind} ${Math.round(used * 100)}% used${reset}`;
    }
  }
  // User-added providers may be keyless (e.g. local Ollama); builtin ones need a key.
  if (a.kind === 'api' && a.providerBuiltin && !input.hasSecret(a.id)) return 'no API key';
  return null;
}

function usedFraction(a: Account, input: PolicyInput): number | null {
  return input.windows ? worstWindow(input.windows(a.id), input.modelId ?? null, input.now).used : null;
}
