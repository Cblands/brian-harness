import { readFileSync } from 'node:fs';
import { testEnv } from '../platform/testMode';
import type { DB } from '../db/db';
import bundled from './prices.json';

/** One row of the bundled price table (USD per million tokens). */
export interface BundlePrice {
  family: 'anthropic' | 'openai';
  id: string;
  inPrice: number;
  outPrice: number;
  cacheReadPrice: number | null;
  cacheWritePrice: number | null;
  asOf: string;
  sourceUrl: string;
}

/** The bundle shipped with this release; BRIAN_PRICES_BUNDLE points at another file (tests). */
export function loadPriceBundle(): BundlePrice[] {
  const override = testEnv('BRIAN_PRICES_BUNDLE');
  if (override) {
    try {
      return (JSON.parse(readFileSync(override, 'utf8')) as { models: BundlePrice[] }).models;
    } catch {
      /* fall back to the shipped table */
    }
  }
  return (bundled as { models: BundlePrice[] }).models;
}

export function bundleIndex(bundle: BundlePrice[]): Map<string, BundlePrice> {
  return new Map(bundle.map((b) => [`${b.family}::${b.id}`, b]));
}

/**
 * Brings every model the user never priced by hand in line with the bundle (keyed by the
 * provider's family and the model id). User-edited prices are never touched. Returns how many
 * rows changed.
 */
export function applyPriceBundle(db: DB, bundle: BundlePrice[], only?: { provider: string; id: string }[]): number {
  const idx = bundleIndex(bundle);
  const rows = db
    .prepare(
      `SELECT m.provider, m.id, p.family, m.in_price, m.out_price, m.cache_price, m.cache_write_price, m.price_as_of FROM models m JOIN providers p ON p.id = m.provider
              WHERE m.price_source IS NULL OR m.price_source = 'bundle'`,
    )
    .all() as {
    provider: string;
    id: string;
    family: string;
    in_price: number | null;
    out_price: number | null;
    cache_price: number | null;
    cache_write_price: number | null;
    price_as_of: string | null;
  }[];
  const upd = db.prepare(
    `UPDATE models SET in_price = ?, out_price = ?, cache_price = ?, cache_write_price = ?, price_source = 'bundle', price_as_of = ? WHERE provider = ? AND id = ?`,
  );
  let changed = 0;
  for (const r of rows) {
    if (only && !only.some((o) => o.provider === r.provider && o.id === r.id)) continue;
    const b = idx.get(`${r.family}::${r.id}`);
    if (!b) continue;
    const same =
      r.in_price === b.inPrice &&
      r.out_price === b.outPrice &&
      r.cache_price === b.cacheReadPrice &&
      r.cache_write_price === b.cacheWritePrice &&
      r.price_as_of === b.asOf;
    if (same) continue;
    upd.run(b.inPrice, b.outPrice, b.cacheReadPrice, b.cacheWritePrice, b.asOf, r.provider, r.id);
    changed++;
  }
  return changed;
}
