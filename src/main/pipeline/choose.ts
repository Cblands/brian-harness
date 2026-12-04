import type { Account, ModelInfo } from '@shared/types';

export interface ModelChoice {
  providerId: string | null;
  /** Set when a stage (or diversity) needs one particular account (coding agents). */
  accountId: string | null;
  modelId: string | null;
  /** How it was chosen, recorded on the stage run. */
  how: string;
}

/** Preferred models when diversity has to switch model within one provider family. */
const PREFERRED: Record<string, string[]> = {
  anthropic: ['claude-opus-5-5', 'claude-fable-5-1', 'claude-sonnet-5', 'claude-opus-5'],
  openai: [],
};

/**
 * Picks the provider/model for a stage. An explicit stage or
 * pass setting wins. Otherwise, with diversity on, a different provider from the previous stage
 * when an enabled account allows it, else a different model of the same provider; without
 * diversity (or no previous stage), the first usable account's provider and its default model.
 * `needsCli`: coding agents run only on Claude Code / Codex subscription accounts.
 */
export function chooseModel(o: {
  explicit: { providerId: string | null; accountId: string | null; modelId: string | null };
  previous: { providerId: string | null; modelId: string | null } | null;
  diversity: boolean;
  needsCli: boolean;
  /** Usable accounts in failover order (enabled, provider enabled, not cooling down). */
  accounts: Pick<Account, 'id' | 'provider' | 'kind' | 'family'>[];
  models(providerId: string): Pick<ModelInfo, 'id' | 'enabled'>[];
}): ModelChoice | null {
  const { explicit } = o;
  const usable = o.accounts.filter((a) => !o.needsCli || a.kind === 'cli');
  if (explicit.accountId) {
    const a = o.accounts.find((x) => x.id === explicit.accountId);
    if (!a) return null;
    if (o.needsCli && a.kind !== 'cli') return null;
    return { providerId: a.provider, accountId: a.id, modelId: explicit.modelId, how: 'stage setting' };
  }
  if (explicit.providerId || explicit.modelId) {
    const providerId = explicit.providerId ?? usable[0]?.provider ?? null;
    const acct = o.needsCli ? usable.find((a) => a.provider === providerId) : null;
    if (o.needsCli && !acct) return null;
    return { providerId, accountId: acct?.id ?? null, modelId: explicit.modelId, how: 'stage setting' };
  }
  if (!usable.length) return null;
  // Subscriptions first (they cost nothing extra), then API keys, in the policy's order.
  const ordered = [...usable.filter((a) => a.kind === 'cli'), ...usable.filter((a) => a.kind !== 'cli')];
  const pick = (a: (typeof ordered)[number], modelId: string | null, how: string): ModelChoice => ({
    providerId: a.provider,
    accountId: o.needsCli ? a.id : null,
    modelId,
    how,
  });
  const prev = o.previous;
  if (!o.diversity || !prev?.providerId) return pick(ordered[0]!, null, o.diversity ? 'first stage: default account and model' : 'default account and model');
  const other = ordered.find((a) => a.provider !== prev.providerId);
  if (other) return pick(other, null, `diversity: a different provider (${other.provider}) than the previous stage (${prev.providerId})`);
  const same = ordered[0]!;
  const enabled = o
    .models(same.provider)
    .filter((m) => m.enabled)
    .map((m) => m.id);
  const prefs = [...(PREFERRED[same.family] ?? []).filter((id) => enabled.includes(id)), ...enabled];
  const model = prefs.find((id) => id !== prev.modelId);
  if (model) return pick(same, model, `diversity: only ${same.provider} is available, so a different model (${model}) than the previous stage`);
  return pick(same, prev.modelId, 'diversity: no other provider or model available');
}
