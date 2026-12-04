import Database from 'better-sqlite3';
import { ulid } from 'ulid';
import m001 from './migrations/001_core.sql?raw';
import m002 from './migrations/002_providers.sql?raw';
import m003 from './migrations/003_app_events.sql?raw';
import m004 from './migrations/004_usage_sync.sql?raw';
import m005 from './migrations/005_prs_brain.sql?raw';
import m006 from './migrations/006_pr_notifications.sql?raw';
import m007 from './migrations/007_comment_reviews.sql?raw';
import m008 from './migrations/008_bot_prs.sql?raw';
import m009 from './migrations/009_merge_conflicts.sql?raw';
import m010 from './migrations/010_review_drafts.sql?raw';
import m011 from './migrations/011_processes.sql?raw';
import m012 from './migrations/012_pr_local_change.sql?raw';
import m013 from './migrations/013_review_agent.sql?raw';
import m014 from './migrations/014_inbox_tiers.sql?raw';
import m015 from './migrations/015_autonomy.sql?raw';
import m016 from './migrations/016_proposals.sql?raw';
import m017 from './migrations/017_agents.sql?raw';
import m018 from './migrations/018_mcp_servers.sql?raw';
import m019 from './migrations/019_conversation_tools.sql?raw';
import m020 from './migrations/020_skills.sql?raw';
import m021 from './migrations/021_inbox_mutes.sql?raw';
import prCommentResolver from '../personas/pr-comment-resolver.md?raw';
import codeReviewEngineer from '../personas/code-review-engineer.md?raw';
import { DEFAULT_PERSONAS, DEFAULT_SETTINGS, SEED_MODELS } from './seed';
import { Autonomy } from '../autonomy/autonomy';

export type DB = Database.Database;

/** Ordered migrations; index + 1 is the PRAGMA user_version after applying. Append only. */
export const MIGRATIONS: string[] = [
  m001,
  m002,
  m003,
  m004,
  m005,
  m006,
  m007,
  m008,
  m009,
  m010,
  m011,
  m012,
  m013,
  m014,
  m015,
  m016,
  m017,
  m018,
  m019,
  m020,
  m021,
];

/** Built-in personas: inserted once by key; user edits are kept; they can't be deleted. */
export const BUILTIN_PERSONAS = [
  { key: 'code-review-engineer', name: 'Code Review Engineer', systemPrompt: codeReviewEngineer.trim() },
  { key: 'pr-comment-resolver', name: 'PR Comment Resolver', systemPrompt: prCommentResolver.trim() },
];

export function openDatabase(path: string): DB {
  const db = new Database(path);
  db.pragma('journal_mode = WAL');
  db.pragma('busy_timeout = 5000');
  migrate(db);
  db.pragma('foreign_keys = ON');
  seed(db);
  return db;
}

/**
 * Applies pending migrations. Foreign keys are off while migrating (table rebuilds need it;
 * the pragma is a no-op inside a transaction), and each migration must pass
 * foreign_key_check before it commits.
 */
export function migrate(db: DB, upTo = MIGRATIONS.length): void {
  const fk = db.pragma('foreign_keys', { simple: true }) as number;
  db.pragma('foreign_keys = OFF');
  try {
    const current = db.pragma('user_version', { simple: true }) as number;
    for (let v = current; v < upTo; v++) {
      db.transaction(() => {
        db.exec(MIGRATIONS[v]!);
        const broken = db.pragma('foreign_key_check') as unknown[];
        if (broken.length) throw new Error(`Migration ${v + 1} left ${broken.length} broken foreign keys`);
        db.pragma(`user_version = ${v + 1}`);
      })();
    }
  } finally {
    if (fk) db.pragma('foreign_keys = ON');
  }
}

function seed(db: DB): void {
  const now = Date.now();
  // Seed prices refresh on every start unless the user edited them (source 'user') or
  // deleted the model (tombstone). Seeds only target builtin providers.
  const upsertModel = db.prepare(`
    INSERT INTO models (provider, id, display_name, in_price, out_price, cache_price, cache_write_price, context_window, source)
    SELECT @provider, @id, @displayName, @inPrice, @outPrice, @cacheReadPrice, @cacheWritePrice, @contextWindow, 'seed'
    WHERE NOT EXISTS (SELECT 1 FROM model_tombstones t WHERE t.provider = @provider AND t.id = @id)
    ON CONFLICT (provider, id) DO UPDATE SET
      display_name = excluded.display_name,
      in_price = excluded.in_price, out_price = excluded.out_price,
      cache_price = excluded.cache_price, cache_write_price = excluded.cache_write_price,
      context_window = COALESCE(excluded.context_window, models.context_window)
    WHERE models.source != 'user'`);
  const insertSetting = db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)');
  db.transaction(() => {
    for (const m of SEED_MODELS) upsertModel.run(m);
    for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) insertSetting.run(k, v);
    new Autonomy(db).seed(now);
    const personaCount = (db.prepare('SELECT COUNT(*) AS n FROM personas WHERE builtin_key IS NULL').get() as { n: number }).n;
    if (personaCount === 0) {
      const ins = db.prepare('INSERT INTO personas (id, name, system_prompt, created_at, updated_at) VALUES (?, ?, ?, ?, ?)');
      for (const p of DEFAULT_PERSONAS) ins.run(ulid(), p.name, p.systemPrompt, now, now);
    }
    const insBuiltin = db.prepare(
      `INSERT INTO personas (id, name, system_prompt, builtin_key, created_at, updated_at)
       SELECT ?, ?, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM personas WHERE builtin_key = ?)`,
    );
    for (const p of BUILTIN_PERSONAS) insBuiltin.run(ulid(), p.name, p.systemPrompt, p.key, now, now, p.key);
  })();
}
