import type { Account, ModelInfo } from '@shared/types';
import type { BackendRegistry } from '../backends/registry';
import type { Notifier } from '../chat/orchestrator';
import type { DB } from '../db/db';
import { applyPriceBundle, loadPriceBundle } from './prices';
import type { Repos } from '../db/repos/index';
import type { Tracker } from '../metrics/metrics';
import type { Monitor } from '../platform/monitors';
import type { SecretStore } from '../chat/orchestrator';

const DAY = 86_400_000;

export interface RefreshResult {
  added: ModelInfo[];
  deprecated: ModelInfo[];
}

/**
 * Model catalog upkeep. A Monitor that wakes hourly and, every
 * `models_refresh_days` (default 7; 0 = off), refreshes each provider's model list through one
 * enabled API-key account: new models arrive disabled with bundled prices when the bundle knows
 * them, vanished ones are marked deprecated, and one Inbox item lists what's new.
 */
export class ModelCatalog implements Monitor {
  readonly id = 'models';
  private running: Promise<RefreshResult> | null = null;

  constructor(
    private readonly deps: {
      repos: Repos;
      db: DB;
      registry: Pick<BackendRegistry, 'forAccount'>;
      secrets: Pick<SecretStore, 'get'>;
      notifier?: Notifier;
      tracker?: Pick<Tracker, 'track'>;
      onChanged(): void;
      now?(): number;
    },
  ) {}

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  /** Scheduler tick: runs only when a refresh is due. Never throws. */
  async poll(): Promise<void> {
    const days = Number(this.deps.repos.settings.get('models_refresh_days') ?? 7);
    if (!(days > 0)) return;
    const last = Number(this.deps.repos.settings.get('models_last_refresh_at') || 0);
    if (last && this.now() - last < days * DAY) return;
    await this.run().catch(() => {});
  }

  /** One refresh across providers now (the scheduled job and Settings › Models "Check now"). */
  run(): Promise<RefreshResult> {
    this.running ??= this.refreshAll().finally(() => (this.running = null));
    return this.running;
  }

  private async refreshAll(): Promise<RefreshResult> {
    const { repos } = this.deps;
    const started = this.now();
    const out: RefreshResult = { added: [], deprecated: [] };
    const errors: string[] = [];
    for (const account of this.accountPerProvider()) {
      try {
        const r = await this.refreshAccount(account);
        out.added.push(...r.added);
        out.deprecated.push(...r.deprecated);
      } catch (e) {
        errors.push(`${account.label}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    repos.settings.set('models_last_refresh_at', String(started));
    repos.settings.set('models_last_refresh_error', errors.join('; '));
    this.deps.tracker?.track('models_refreshed', { meta: { added: out.added.length, deprecated: out.deprecated.length, errors: errors.length } });
    if (out.added.length) {
      const byProvider = new Map<string, ModelInfo[]>();
      for (const m of out.added) byProvider.set(m.provider, [...(byProvider.get(m.provider) ?? []), m]);
      const names = [...byProvider.keys()].map((p) => repos.providers.get(p)?.label ?? p);
      const unpriced = out.added.filter((m) => m.inPrice === null).length;
      this.deps.notifier?.notify({
        sourceKind: 'models_new',
        sourceId: null,
        dedupeKey: `models_new:${started}`,
        title: `${out.added.length} new model${out.added.length === 1 ? '' : 's'} from ${names.join(', ')}: review prices`,
        body: `${out.added
          .map((m) => m.displayName)
          .slice(0, 8)
          .join(', ')}${out.added.length > 8 ? '…' : ''} · added disabled${unpriced ? ` · ${unpriced} unpriced` : ''}`,
        target: { view: 'settings', tab: 'models', modelsAddedSince: started },
        tier: 'activity',
      });
    }
    this.deps.onChanged();
    return out;
  }

  /** Refreshes one provider through one account (also the Settings › Models menu). */
  async refreshAccount(account: Account): Promise<RefreshResult> {
    if (account.kind !== 'api') throw new Error('Model lists come from API accounts');
    const list = await this.deps.registry.forAccount(account).listModels(account, this.deps.secrets.get(account.id));
    const r = this.deps.repos.models.upsertDiscovered(list, { enabledNew: false, now: this.now() });
    // New models get the bundled price when the bundle knows them.
    if (r.added.length) applyPriceBundle(this.deps.db, loadPriceBundle(), r.added);
    return { added: r.added.map((m) => this.deps.repos.models.get(m.provider, m.id)!), deprecated: r.deprecated };
  }

  /** One enabled API-key account per enabled provider (priority order; keyless custom providers count). */
  private accountPerProvider(): Account[] {
    const seen = new Set<string>();
    const out: Account[] = [];
    for (const a of this.deps.repos.accounts.list().sort((x, y) => x.priority - y.priority)) {
      if (a.kind !== 'api' || !a.enabled || !a.providerEnabled || seen.has(a.provider)) continue;
      if (a.providerBuiltin && !this.deps.secrets.get(a.id)) continue;
      seen.add(a.provider);
      out.push(a);
    }
    return out;
  }
}
