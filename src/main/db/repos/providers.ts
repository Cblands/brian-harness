import type { ModelInfo, Provider } from '@shared/types';
import type { DB } from '../db';
import { num, type Row } from './row';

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
  };
}

export function createProvidersRepo(db: DB) {
  type PriceFields = Pick<ModelInfo, 'inPrice' | 'outPrice' | 'cacheReadPrice' | 'cacheWritePrice'>;
  const models = {
    /** All models for a provider, or every provider. */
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
    /** Adds models discovered from a provider's list endpoint without clobbering known prices. */
    upsertDiscovered(list: Pick<ModelInfo, 'id' | 'provider' | 'displayName' | 'contextWindow'>[]): number {
      const stmt = db.prepare(`
        INSERT INTO models (provider, id, display_name, context_window, source) VALUES (?, ?, ?, ?, 'api')
        ON CONFLICT (id) DO UPDATE SET context_window = COALESCE(excluded.context_window, models.context_window)`);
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
    update(provider: Provider, id: string, patch: Partial<PriceFields & Pick<ModelInfo, 'displayName' | 'contextWindow'>>): ModelInfo {
      const cur = this.get(provider, id);
      if (!cur) throw new Error(`Unknown model ${provider}/${id}`);
      const next = { ...cur, ...patch };
      db.prepare(
        `UPDATE models SET display_name = ?, in_price = ?, out_price = ?, cache_price = ?, cache_write_price = ?, context_window = ?,
           source = 'user' WHERE provider = ? AND id = ?`,
      ).run(next.displayName, next.inPrice, next.outPrice, next.cacheReadPrice, next.cacheWritePrice, next.contextWindow, provider, id);
      return this.get(provider, id)!;
    },
  };
  return { models };
}
