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
    priceSource: (str(r.price_source) as ModelInfo['priceSource']) ?? null,
    priceAsOf: str(r.price_as_of),
    addedAt: num(r.added_at),
    deprecatedAt: num(r.deprecated_at),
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
        `INSERT INTO models (provider, id, display_name, in_price, out_price, cache_price, cache_write_price, context_window, source, enabled, price_source)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'user', ?, ?)`,
      ).run(
        m.provider,
        m.id,
        m.displayName,
        m.inPrice,
        m.outPrice,
        m.cacheReadPrice,
        m.cacheWritePrice,
        m.contextWindow,
        m.enabled === false ? 0 : 1,
        m.inPrice !== null || m.outPrice !== null ? 'user' : null,
      );
      db.prepare('DELETE FROM model_tombstones WHERE provider = ? AND id = ?').run(m.provider, m.id);
      return this.get(m.provider, m.id)!;
    },
    /**
     * Applies a provider's model list: new models are added (disabled when `enabledNew` is
     * false, so pickers stay clean) with added_at; listed models lose any deprecation; seed/api
     * models the provider no longer lists are marked deprecated (kept, not deleted). Returns the
     * added and newly deprecated models.
     */
    upsertDiscovered(
      list: Pick<ModelInfo, 'id' | 'provider' | 'displayName' | 'contextWindow'>[],
      opts: { enabledNew?: boolean; now?: number; markMissing?: boolean } = {},
    ): { added: ModelInfo[]; deprecated: ModelInfo[] } {
      const now = opts.now ?? Date.now();
      const ins = db.prepare(`
        INSERT INTO models (provider, id, display_name, context_window, source, enabled, added_at) VALUES (?, ?, ?, ?, 'api', ?, ?)
        ON CONFLICT (provider, id) DO UPDATE SET context_window = COALESCE(excluded.context_window, models.context_window), deprecated_at = NULL`);
      const added: ModelInfo[] = [];
      const deprecated: ModelInfo[] = [];
      db.transaction(() => {
        for (const m of list) {
          const isNew = !this.get(m.provider, m.id);
          ins.run(m.provider, m.id, m.displayName, m.contextWindow, opts.enabledNew === false ? 0 : 1, isNew ? now : null);
          if (isNew) added.push(this.get(m.provider, m.id)!);
        }
        const providersSeen = [...new Set(list.map((m) => m.provider))];
        if (opts.markMissing !== false) {
          for (const provider of providersSeen) {
            const listed = new Set(list.filter((m) => m.provider === provider).map((m) => m.id));
            for (const m of this.list(provider)) {
              if (listed.has(m.id) || m.deprecatedAt || m.source === 'user') continue;
              db.prepare('UPDATE models SET deprecated_at = ? WHERE provider = ? AND id = ?').run(now, provider, m.id);
              deprecated.push(this.get(provider, m.id)!);
            }
          }
        }
      })();
      return { added, deprecated };
    },
    /**
     * Edits a model. Changing a price marks the prices as the user's (the bundled table no
     * longer updates them); other edits (name, context, enabled) leave price provenance alone.
     * Prices are per million tokens; null means unknown (turns are recorded as 'unpriced').
     */
    update(provider: Provider, id: string, patch: Partial<PriceFields & Pick<ModelInfo, 'displayName' | 'contextWindow' | 'enabled'>>): ModelInfo {
      const cur = this.get(provider, id);
      if (!cur) throw new Error(`Unknown model ${provider}/${id}`);
      const next = { ...cur, ...patch };
      const priceEdited = (['inPrice', 'outPrice', 'cacheReadPrice', 'cacheWritePrice'] as const).some((k) => k in patch && patch[k] !== cur[k]);
      db.prepare(
        `UPDATE models SET display_name = ?, in_price = ?, out_price = ?, cache_price = ?, cache_write_price = ?, context_window = ?,
           enabled = ?, price_source = ?, price_as_of = ? WHERE provider = ? AND id = ?`,
      ).run(
        next.displayName,
        next.inPrice,
        next.outPrice,
        next.cacheReadPrice,
        next.cacheWritePrice,
        next.contextWindow,
        next.enabled ? 1 : 0,
        priceEdited ? 'user' : (cur.priceSource ?? null),
        priceEdited ? null : (cur.priceAsOf ?? null),
        provider,
        id,
      );
      return this.get(provider, id)!;
    },
    /** Puts a model back on the bundled price (Settings › Models "use bundle price"). */
    useBundlePrice(
      provider: Provider,
      id: string,
      b: { inPrice: number; outPrice: number; cacheReadPrice: number | null; cacheWritePrice: number | null; asOf: string },
    ): ModelInfo {
      db.prepare(
        `UPDATE models SET in_price = ?, out_price = ?, cache_price = ?, cache_write_price = ?, price_source = 'bundle', price_as_of = ? WHERE provider = ? AND id = ?`,
      ).run(b.inPrice, b.outPrice, b.cacheReadPrice, b.cacheWritePrice, b.asOf, provider, id);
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
