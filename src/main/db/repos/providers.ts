import type { ModelInfo, Provider, ProviderFamily, ProviderInfo } from '@shared/types';
import type { DB } from '../db';
import { bool, num, str, type Row } from './row';

function toProvider(r: Row): ProviderInfo {
  return {
    id: String(r.id),
    label: String(r.label),
    family: r.family as ProviderFamily,
    baseUrl: str(r.base_url),
    builtin: bool(r.builtin),
    enabled: bool(r.enabled),
    createdAt: Number(r.created_at),
  };
}

function toModel(r: Row): ModelInfo {
  return {
    id: String(r.id),
    provider: r.provider as Provider,
    displayName: String(r.display_name),
    inPrice: num(r.in_price),
    outPrice: num(r.out_price),
    cacheReadPrice: num(r.cache_price),
    cacheWritePrice: num(r.cache_write_price),
    contextWindow: num(r.context_window),
    source: r.source as ModelInfo['source'],
    enabled: bool(r.enabled),
  };
}

export function createProvidersRepo(db: DB) {
  const providers = {
    list(): ProviderInfo[] {
      return (db.prepare('SELECT * FROM providers ORDER BY builtin DESC, label').all() as Row[]).map(toProvider);
    },
    get(id: string): ProviderInfo | null {
      const r = db.prepare('SELECT * FROM providers WHERE id = ?').get(id) as Row | undefined;
      return r ? toProvider(r) : null;
    },
    create(p: { id: string; label: string; family: ProviderFamily; baseUrl: string | null }): ProviderInfo {
      if (this.get(p.id)) throw new Error(`A provider with id "${p.id}" already exists`);
      db.prepare('INSERT INTO providers (id, label, family, base_url, builtin, enabled, created_at) VALUES (?, ?, ?, ?, 0, 1, ?)').run(
        p.id,
        p.label,
        p.family,
        p.baseUrl,
        Date.now(),
      );
      return this.get(p.id)!;
    },
    update(id: string, patch: Partial<Pick<ProviderInfo, 'label' | 'baseUrl' | 'enabled'>>): ProviderInfo {
      const cur = this.get(id);
      if (!cur) throw new Error(`Unknown provider ${id}`);
      const next = { ...cur, ...patch };
      db.prepare('UPDATE providers SET label = ?, base_url = ?, enabled = ? WHERE id = ?').run(next.label, next.baseUrl, next.enabled ? 1 : 0, id);
      return this.get(id)!;
    },
    /** Import: insert or update non-builtin providers; builtin rows only take label/enabled. */
    upsert(p: Omit<ProviderInfo, 'createdAt'>): void {
      const cur = this.get(p.id);
      if (!cur) {
        db.prepare('INSERT INTO providers (id, label, family, base_url, builtin, enabled, created_at) VALUES (?, ?, ?, ?, 0, ?, ?)').run(
          p.id,
          p.label,
          p.family,
          p.baseUrl,
          p.enabled ? 1 : 0,
          Date.now(),
        );
      } else if (cur.builtin) {
        this.update(p.id, { label: p.label, enabled: p.enabled });
      } else {
        db.prepare('UPDATE providers SET label = ?, family = ?, base_url = ?, enabled = ? WHERE id = ?').run(
          p.label,
          p.family,
          p.baseUrl,
          p.enabled ? 1 : 0,
          p.id,
        );
      }
    },
    usage(id: string): { accounts: number; models: number } {
      const a = db.prepare('SELECT COUNT(*) AS n FROM accounts WHERE provider = ?').get(id) as { n: number };
      const m = db.prepare('SELECT COUNT(*) AS n FROM models WHERE provider = ?').get(id) as { n: number };
      return { accounts: a.n, models: m.n };
    },
    delete(id: string): void {
      const cur = this.get(id);
      if (!cur) throw new Error(`Unknown provider ${id}`);
      if (cur.builtin) throw new Error(`${cur.label} is built in; disable it instead`);
      const u = this.usage(id);
      if (u.accounts || u.models) {
        throw new Error(
          `${cur.label} still has ${[u.accounts && `${u.accounts} account(s)`, u.models && `${u.models} model(s)`].filter(Boolean).join(' and ')}; remove them first`,
        );
      }
      db.transaction(() => {
        db.prepare('DELETE FROM model_tombstones WHERE provider = ?').run(id);
        db.prepare('DELETE FROM providers WHERE id = ?').run(id);
      })();
    },
  };

  type PriceFields = Pick<ModelInfo, 'inPrice' | 'outPrice' | 'cacheReadPrice' | 'cacheWritePrice'>;
  const models = {
    /** All models (incl. disabled) for a provider, or every provider. */
    list(provider?: Provider): ModelInfo[] {
      const rows = provider
        ? db.prepare('SELECT * FROM models WHERE provider = ? ORDER BY display_name').all(provider)
        : db.prepare('SELECT * FROM models ORDER BY provider, display_name').all();
      return (rows as Row[]).map(toModel);
    },
    get(provider: Provider, id: string): ModelInfo | null {
      const r = db.prepare('SELECT * FROM models WHERE provider = ? AND id = ?').get(provider, id) as Row | undefined;
      return r ? toModel(r) : null;
    },
    create(m: Omit<ModelInfo, 'source' | 'enabled'> & { enabled?: boolean }): ModelInfo {
      if (!providers.get(m.provider)) throw new Error(`Unknown provider ${m.provider}`);
      if (this.get(m.provider, m.id)) throw new Error(`${m.provider} already has a model "${m.id}"`);
      db.prepare(
        `INSERT INTO models (provider, id, display_name, in_price, out_price, cache_price, cache_write_price, context_window, source, enabled)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'user', ?)`,
      ).run(m.provider, m.id, m.displayName, m.inPrice, m.outPrice, m.cacheReadPrice, m.cacheWritePrice, m.contextWindow, m.enabled === false ? 0 : 1);
      db.prepare('DELETE FROM model_tombstones WHERE provider = ? AND id = ?').run(m.provider, m.id);
      return this.get(m.provider, m.id)!;
    },
    /** Adds models discovered from a provider's list endpoint without clobbering known prices. */
    upsertDiscovered(list: Pick<ModelInfo, 'id' | 'provider' | 'displayName' | 'contextWindow'>[]): number {
      const stmt = db.prepare(`
        INSERT INTO models (provider, id, display_name, context_window, source) VALUES (?, ?, ?, ?, 'api')
        ON CONFLICT (provider, id) DO UPDATE SET context_window = COALESCE(excluded.context_window, models.context_window)`);
      let added = 0;
      db.transaction(() => {
        for (const m of list) {
          if (!this.get(m.provider, m.id)) added++;
          stmt.run(m.provider, m.id, m.displayName, m.contextWindow);
        }
      })();
      return added;
    },
    /**
     * Any edit marks the row 'user' so startup seeding no longer overwrites it. Prices are
     * per million tokens; null means unknown (turns are recorded as 'unpriced').
     */
    update(provider: Provider, id: string, patch: Partial<PriceFields & Pick<ModelInfo, 'displayName' | 'contextWindow' | 'enabled'>>): ModelInfo {
      const cur = this.get(provider, id);
      if (!cur) throw new Error(`Unknown model ${provider}/${id}`);
      const next = { ...cur, ...patch };
      db.prepare(
        `UPDATE models SET display_name = ?, in_price = ?, out_price = ?, cache_price = ?, cache_write_price = ?, context_window = ?,
           enabled = ?, source = 'user' WHERE provider = ? AND id = ?`,
      ).run(next.displayName, next.inPrice, next.outPrice, next.cacheReadPrice, next.cacheWritePrice, next.contextWindow, next.enabled ? 1 : 0, provider, id);
      return this.get(provider, id)!;
    },
    /** Import: insert or overwrite as a user row. */
    upsert(m: ModelInfo): void {
      if (this.get(m.provider, m.id)) {
        this.update(m.provider, m.id, m);
      } else {
        this.create(m);
      }
    },
    /**
     * Deletes the model row. Messages and usage keep the model id string, so history and
     * totals are unaffected. Seed models get a tombstone so the next start doesn't re-add them.
     */
    delete(provider: Provider, id: string): void {
      const cur = this.get(provider, id);
      if (!cur) throw new Error(`Unknown model ${provider}/${id}`);
      db.transaction(() => {
        db.prepare('DELETE FROM models WHERE provider = ? AND id = ?').run(provider, id);
        db.prepare('INSERT OR IGNORE INTO model_tombstones (provider, id) VALUES (?, ?)').run(provider, id);
      })();
    },
  };
  return { providers, models };
}
