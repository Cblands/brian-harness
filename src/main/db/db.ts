import Database from 'better-sqlite3';
import { ulid } from 'ulid';
import m001 from './migrations/001_core.sql?raw';
import { DEFAULT_PERSONAS, DEFAULT_SETTINGS, SEED_MODELS } from './seed';

export type DB = Database.Database;

/** Ordered migrations; index + 1 is the PRAGMA user_version after applying. Append only. */
export const MIGRATIONS: string[] = [m001];

export function openDatabase(path: string): DB {
  const db = new Database(path);
  db.pragma('journal_mode = WAL');
  db.pragma('busy_timeout = 5000');
  migrate(db);
  db.pragma('foreign_keys = ON');
  seed(db);
  return db;
}

/** Applies pending migrations, each in its own transaction. */
export function migrate(db: DB): void {
  const current = db.pragma('user_version', { simple: true }) as number;
  for (let v = current; v < MIGRATIONS.length; v++) {
    db.transaction(() => {
      db.exec(MIGRATIONS[v]!);
      db.pragma(`user_version = ${v + 1}`);
    })();
  }
}

function seed(db: DB): void {
  const now = Date.now();
  // Seed prices refresh on every start unless the user edited them (source 'user').
  const upsertModel = db.prepare(`
    INSERT INTO models (provider, id, display_name, in_price, out_price, cache_price, cache_write_price, context_window, source)
    VALUES (@provider, @id, @displayName, @inPrice, @outPrice, @cacheReadPrice, @cacheWritePrice, @contextWindow, 'seed')
    ON CONFLICT (id) DO UPDATE SET
      display_name = excluded.display_name,
      in_price = excluded.in_price, out_price = excluded.out_price,
      cache_price = excluded.cache_price, cache_write_price = excluded.cache_write_price,
      context_window = COALESCE(excluded.context_window, models.context_window)
    WHERE models.source != 'user'`);
  const insertSetting = db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)');
  db.transaction(() => {
    for (const m of SEED_MODELS) upsertModel.run(m);
    for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) insertSetting.run(k, v);
    const personaCount = (db.prepare('SELECT COUNT(*) AS n FROM personas').get() as { n: number }).n;
    if (personaCount === 0) {
      const ins = db.prepare('INSERT INTO personas (id, name, system_prompt, created_at, updated_at) VALUES (?, ?, ?, ?, ?)');
      for (const p of DEFAULT_PERSONAS) ins.run(ulid(), p.name, p.systemPrompt, now, now);
    }
  })();
}
