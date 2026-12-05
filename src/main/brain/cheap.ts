import type { Account } from '@shared/types';
import { UNTRUSTED_RULE } from '@shared/untrusted';
import type { Repos } from '../db/repos/index';
import type { BackendRegistry } from '../backends/registry';
import type { Orchestrator, SecretStore } from '../chat/orchestrator';

export interface CheapResult {
  text: string;
  accountId: string;
  modelId: string | null;
  costUsd: number;
}

export interface CheapDeps {
  repos: Repos;
  registry: Pick<BackendRegistry, 'forAccount'>;
  secrets: SecretStore;
  orchestrator: Pick<Orchestrator, 'rankAccounts' | 'recordAgentUsage'>;
}

/**
 * One-shot turns on the cheap tier (Settings › General: cheap model and account), for the brain's
 * background work: digests, "what was learned" notes, exemplar diffs, consolidation. No
 * conversation and no tools: a system prompt and one user message, with chat's account policy and
 * failover, and usage recorded on the account that answered.
 */
export class CheapModel {
  constructor(private readonly deps: CheapDeps) {}

  private choice() {
    const get = (k: string) => this.deps.repos.settings.get(k) || null;
    return { providerId: get('cheap_provider_id') ?? 'anthropic', modelId: get('cheap_model_id'), accountId: get('cheap_model_account_id') };
  }

  /** An account could serve a cheap turn right now. */
  available(): boolean {
    const c = this.choice();
    return this.deps.orchestrator.rankAccounts(c).candidates.length > 0;
  }

  async complete(input: { system: string; prompt: string; signal?: AbortSignal }): Promise<CheapResult> {
    const c = this.choice();
    const { candidates, skipped } = this.deps.orchestrator.rankAccounts(c);
    if (!candidates.length)
      throw new Error(
        `No account for the cheap model${skipped.length ? `: ${skipped.map((s) => s.reason).join('; ')}` : ' (Settings › General › Cheap model)'}`,
      );
    const errors: string[] = [];
    for (const account of candidates) {
      const r = await this.attempt(account, c.modelId, input);
      if (input.signal?.aborted) throw new Error('Stopped');
      if (!r.failure) return r.result;
      errors.push(`${account.label}: ${r.failure}`);
    }
    throw new Error(`The cheap model failed: ${errors.join('; ')}`);
  }

  /** One turn on exactly this account and model (no failover): the onboarding wizard's connection test. */
  async completeOn(
    account: Account,
    modelId: string | null,
    input: { system: string; prompt: string; signal?: AbortSignal },
  ): Promise<CheapResult & { servedModel: string | null }> {
    const r = await this.attempt(account, modelId, input);
    if (r.failure) throw new Error(r.failure);
    return r.result;
  }

  private async attempt(
    account: Account,
    modelId: string | null,
    input: { system: string; prompt: string; signal?: AbortSignal },
  ): Promise<{ failure: string | null; result: CheapResult & { servedModel: string | null } }> {
    const backend = this.deps.registry.forAccount(account);
    const secret = account.kind === 'api' ? this.deps.secrets.get(account.id) : null;
    let text = '';
    let served: string | undefined;
    let usage = null as Parameters<Orchestrator['recordAgentUsage']>[3] | null;
    let failure: string | null = null;
    for await (const ev of backend.stream(
      { account, secret, model: modelId, system: `${input.system}\n\n${UNTRUSTED_RULE}`, history: [], prompt: input.prompt, resumeSessionId: null },
      input.signal ?? new AbortController().signal,
    )) {
      if (ev.type === 'text_delta') text += ev.text;
      else if (ev.type === 'usage') usage = ev.usage;
      else if (ev.type === 'done') served = ev.servedModel;
      else if (ev.type === 'error' || ev.type === 'rate_limited') failure = ev.message;
    }
    const costUsd = usage ? this.deps.orchestrator.recordAgentUsage(account, modelId, served, usage) : 0;
    return { failure, result: { text: text.trim(), accountId: account.id, modelId, costUsd, servedModel: served ?? null } };
  }
}
