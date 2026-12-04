import { safeStorage } from 'electron';
import type { Account, UsageSyncInfo } from '@shared/types';
import type { BackendRegistry } from '../backends/registry';
import type { Repos } from '../db/repos/index';
import { sumAnthropicCost, sumOpenAICost } from './planUsage';
import { periodStart } from './usage';

const CONCURRENCY = 3;
const HTTP_TIMEOUT_MS = 20_000;

/**
 * Keeps each account's real usage in sync with its provider:
 * - subscriptions: plan limit windows (a Claude Code reply, Codex session log), which failover reads;
 * - API accounts with an admin key: provider-reported organization spend for the budget period.
 * Runs at startup, on an interval (settings.usage_sync_minutes, default once a day), after subscription turns,
 * and on demand. Concurrent requests for the same account share one run.
 */
export class UsageSync {
  private readonly inflight = new Map<string, Promise<UsageSyncInfo>>();
  private timer: NodeJS.Timeout | null = null;
  private readonly pendingAfterTurn = new Map<string, NodeJS.Timeout>();

  constructor(
    private readonly deps: {
      repos: Repos;
      registry: BackendRegistry;
      adminKeys: Pick<AdminKeys, 'get'>;
      onChanged(): void;
      fetch?: typeof fetch;
    },
  ) {}

  /** (Re)arms the periodic sync from settings. Call again after the setting changes. */
  schedule(initialDelayMs = 5_000): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    const minutes = Number(this.deps.repos.settings.get('usage_sync_minutes') ?? '1440');
    setTimeout(() => void this.syncAll({ scheduled: true }), initialDelayMs);
    if (minutes > 0) this.timer = setInterval(() => void this.syncAll({ scheduled: true }), minutes * 60_000);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    for (const t of this.pendingAfterTurn.values()) clearTimeout(t);
  }

  /** After a subscription turn the plan numbers moved; refresh that account shortly. */
  afterTurn(accountId: string): void {
    const a = this.deps.repos.accounts.get(accountId);
    if (!a || a.kind !== 'cli') return;
    clearTimeout(this.pendingAfterTurn.get(accountId));
    this.pendingAfterTurn.set(
      accountId,
      setTimeout(() => {
        this.pendingAfterTurn.delete(accountId);
        void this.syncAccount(accountId).then(() => this.deps.onChanged());
      }, 3_000),
    );
  }

  /** `scheduled`: the startup/interval run, which leaves accounts synced within the interval alone. */
  async syncAll(opts: { scheduled?: boolean } = {}): Promise<UsageSyncInfo[]> {
    const accounts = this.deps.repos.accounts.list().filter((a) => a.enabled && a.providerEnabled);
    const results: UsageSyncInfo[] = [];
    let next = 0;
    const worker = async () => {
      while (next < accounts.length) {
        const a = accounts[next++]!;
        results.push(await this.syncAccount(a.id, opts));
      }
    };
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, accounts.length) }, worker));
    this.deps.onChanged();
    return results;
  }

  syncAccount(accountId: string, opts: { scheduled?: boolean } = {}): Promise<UsageSyncInfo> {
    const pending = this.inflight.get(accountId);
    if (pending) return pending;
    const run = this.run(accountId, !!opts.scheduled).finally(() => this.inflight.delete(accountId));
    this.inflight.set(accountId, run);
    return run;
  }

  private async run(accountId: string, scheduled = false): Promise<UsageSyncInfo> {
    const { repos } = this.deps;
    const a = repos.accounts.get(accountId);
    if (!a) throw new Error('Unknown account');
    const now = Date.now();
    const base: UsageSyncInfo = { accountId, syncedAt: now, status: 'unsupported', detail: null, asOf: null, orgSpendUsd: null, orgSpendSince: null };
    let info: UsageSyncInfo;
    try {
      // Restarts don't re-sync (or re-check idle Claude accounts) sooner than the interval.
      const prev = scheduled ? repos.usageSync.get(a.id) : null;
      const intervalMs = (Number(repos.settings.get('usage_sync_minutes') ?? '1440') || 1440) * 60_000;
      if (prev?.status === 'ok' && prev.asOf && now - prev.asOf < intervalMs - 60_000) return prev;
      info = a.kind === 'cli' ? await this.syncPlan(a, base) : await this.syncSpend(a, base);
    } catch (e) {
      info = { ...base, status: 'error', detail: e instanceof Error ? e.message : String(e) };
    }
    repos.usageSync.upsert(info);
    return info;
  }

  private async syncPlan(a: Account, base: UsageSyncInfo): Promise<UsageSyncInfo> {
    const backend = this.deps.registry.forAccount(a);
    if (!backend.planUsage) return { ...base, detail: 'This CLI does not report plan usage' };
    // A recent Claude Code turn already reported every window (rate_limit_event.unifiedWindows):
    // use that rather than spending a turn to ask again.
    const { repos } = this.deps;
    const freshMs = Math.max(5, Number(repos.settings.get('usage_sync_minutes') ?? '1440') || 1440) * 60_000;
    const recent = repos.rateLimits.forAccount(a.id).filter((w) => w.source === 'stream' && w.remaining !== null && base.syncedAt - w.updatedAt < freshMs);
    if (a.family === 'anthropic' && recent.some((w) => w.kind === 'five_hour')) {
      const asOf = Math.max(...recent.map((w) => w.updatedAt));
      return { ...base, status: 'ok', asOf, detail: 'From the last Claude Code turn' };
    }
    const r = await backend.planUsage(a, { probe: repos.settings.get('claude_usage_probe') !== '0' });
    if (r.status !== 'ok') return { ...base, status: r.status, detail: r.detail };
    this.deps.repos.rateLimits.replaceSynced(a.id, r.windows, r.observedAt);
    return { ...base, status: 'ok', asOf: r.observedAt };
  }

  private async syncSpend(a: Account, base: UsageSyncInfo): Promise<UsageSyncInfo> {
    if (!a.providerBuiltin || a.config.baseUrl || a.providerBaseUrl) {
      return { ...base, detail: 'Spend reports are only available from Anthropic and OpenAI directly' };
    }
    const key = this.deps.adminKeys.get(a.id);
    if (!key) return { ...base, detail: 'Add an admin key to see organization spend' };
    const since = periodStart(a.budgetPeriod, base.syncedAt);
    const usd = a.family === 'anthropic' ? await this.anthropicSpend(key, since) : await this.openaiSpend(key, since);
    return { ...base, status: 'ok', asOf: base.syncedAt, orgSpendUsd: usd, orgSpendSince: since };
  }

  private async getJson(url: string, headers: Record<string, string>): Promise<unknown> {
    const res = await (this.deps.fetch ?? fetch)(url, { headers, signal: AbortSignal.timeout(HTTP_TIMEOUT_MS) });
    if (!res.ok) {
      const body = (await res.text()).slice(0, 200);
      throw new Error(res.status === 401 || res.status === 403 ? `Admin key rejected (${res.status})` : `HTTP ${res.status}: ${body}`);
    }
    return res.json();
  }

  private async anthropicSpend(key: string, since: number): Promise<number> {
    const pages: Parameters<typeof sumAnthropicCost>[0] = [];
    let page: string | null = null;
    for (let i = 0; i < 10; i++) {
      const q = new URLSearchParams({ starting_at: new Date(since).toISOString(), bucket_width: '1d', limit: '31' });
      if (page) q.set('page', page);
      const json = (await this.getJson(`https://api.anthropic.com/v1/organizations/cost_report?${q}`, {
        'x-api-key': key,
        'anthropic-version': '2023-06-01',
      })) as { data?: []; has_more?: boolean; next_page?: string | null };
      pages.push(json);
      if (!json.has_more || !json.next_page) break;
      page = json.next_page;
    }
    return sumAnthropicCost(pages);
  }

  private async openaiSpend(key: string, since: number): Promise<number> {
    const pages: Parameters<typeof sumOpenAICost>[0] = [];
    let page: string | null = null;
    for (let i = 0; i < 10; i++) {
      const q = new URLSearchParams({ start_time: String(Math.floor(since / 1000)), bucket_width: '1d', limit: '31' });
      if (page) q.set('page', page);
      const json = (await this.getJson(`https://api.openai.com/v1/organization/costs?${q}`, {
        Authorization: `Bearer ${key}`,
      })) as { data?: []; has_more?: boolean; next_page?: string | null };
      pages.push(json);
      if (!json.has_more || !json.next_page) break;
      page = json.next_page;
    }
    return sumOpenAICost(pages);
  }
}

/** Admin keys, encrypted like API keys (safeStorage / Keychain). Only used for spend reports. */
export class AdminKeys {
  private readonly cache = new Map<string, string>();
  constructor(private readonly repos: Repos) {}

  get(accountId: string): string | null {
    const hit = this.cache.get(accountId);
    if (hit) return hit;
    const c = this.repos.adminSecrets.get(accountId);
    if (!c) return null;
    try {
      const plain = safeStorage.decryptString(c);
      this.cache.set(accountId, plain);
      return plain;
    } catch {
      return null;
    }
  }

  has(accountId: string): boolean {
    return this.repos.adminSecrets.has(accountId);
  }

  forgetAll(): void {
    this.cache.clear();
  }

  set(accountId: string, key: string | null): void {
    this.cache.delete(accountId);
    if (key === null) return this.repos.adminSecrets.delete(accountId);
    if (!safeStorage.isEncryptionAvailable()) throw new Error('OS encryption (Keychain) is unavailable; refusing to store the key');
    this.repos.adminSecrets.set(accountId, safeStorage.encryptString(key.trim()));
  }
}
