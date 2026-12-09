import { chmodSync, closeSync, existsSync, openSync } from 'node:fs';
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
import m022 from './migrations/022_model_catalog.sql?raw';
import m023 from './migrations/023_pipelines.sql?raw';
import m024 from './migrations/024_proposal_cap.sql?raw';
import m025 from './migrations/025_brain_profile.sql?raw';
import m026 from './migrations/026_oncall.sql?raw';
import m027 from './migrations/027_runbooks.sql?raw';
import m028 from './migrations/028_agent_investigate.sql?raw';
import m029 from './migrations/029_alert_auto_ack.sql?raw';
import m030 from './migrations/030_incidents.sql?raw';
import m031 from './migrations/031_alert_fixes.sql?raw';
import m032 from './migrations/032_discussions.sql?raw';
import m033 from './migrations/033_review_threads.sql?raw';
import m034 from './migrations/034_brain_retrieval.sql?raw';
import m035 from './migrations/035_brain_digests.sql?raw';
import m036 from './migrations/036_brain_episodic.sql?raw';
import m037 from './migrations/037_brain_agents.sql?raw';
import m038 from './migrations/038_autonomy_defaults_observe.sql?raw';
import m039 from './migrations/039_review_coverage.sql?raw';
import m040 from './migrations/040_repo_source.sql?raw';
import m041 from './migrations/041_repo_related.sql?raw';
import m042 from './migrations/042_investigation_logins.sql?raw';
import m043 from './migrations/043_drop_unused_columns.sql?raw';
import m044 from './migrations/044_note_author.sql?raw';
import m045 from './migrations/045_indexes.sql?raw';
import m046 from './migrations/046_issue_work.sql?raw';
import prCommentResolver from '../personas/pr-comment-resolver.md?raw';
import codeReviewEngineer from '../personas/code-review-engineer.md?raw';
import reviewValidator from '../personas/review-validator.md?raw';
import onCallInvestigator from '../personas/on-call-investigator.md?raw';
import fixPlanner from '../personas/fix-planner.md?raw';
import { DEFAULT_PERSONAS, DEFAULT_SETTINGS, SEED_MODELS } from './seed';
import { Autonomy } from '../autonomy/autonomy';
import { applyPriceBundle, loadPriceBundle } from '../providers/prices';
import { createPipelinesRepo } from './repos/pipelines';
import { createProfileRepo } from './repos/profile';
import { createRunbooksRepo } from './repos/runbooks';
import { PROFILE_TEMPLATE } from '@shared/profile';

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
  m022,
  m023,
  m024,
  m025,
  m026,
  m027,
  m028,
  m029,
  m030,
  m031,
  m032,
  m033,
  m034,
  m035,
  m036,
  m037,
  m038,
  m039,
  m040,
  m041,
  m042,
  m043,
  m044,
  m045,
  m046,
];

/** Built-in personas: inserted once by key; user edits are kept; they can't be deleted. */
export const BUILTIN_PERSONAS = [
  { key: 'code-review-engineer', name: 'Code Review Engineer', systemPrompt: codeReviewEngineer.trim() },
  { key: 'pr-comment-resolver', name: 'PR Comment Resolver', systemPrompt: prCommentResolver.trim() },
  { key: 'review-validator', name: 'Review Validator', systemPrompt: reviewValidator.trim() },
  { key: 'on-call-investigator', name: 'On-call Investigator', systemPrompt: onCallInvestigator.trim() },
  { key: 'fix-planner', name: 'Fix Planner', systemPrompt: fixPlanner.trim() },
];

/**
 * Makes the database file readable by its owner only, before SQLite opens it: the write-ahead log
 * and the shared-memory file SQLite creates next to it take their permissions from it.
 */
function ownerOnly(path: string): void {
  if (path === ':memory:' || path === '') return;
  if (!existsSync(path)) closeSync(openSync(path, 'a', 0o600));
  for (const file of [path, `${path}-wal`, `${path}-shm`]) if (existsSync(file)) chmodSync(file, 0o600);
}

/** More than twice the statements the code holds. Reaching it means statement text is being built from data; the store then starts again. */
const MAX_KEPT_STATEMENTS = 1000;

/**
 * Makes `db.prepare` compile each statement text once and hand back the same statement after
 * that. The repositories write `db.prepare(sql).get(...)` where they use it, which reads well and
 * compiled the SQL again on every call: for a lookup by key, compiling cost several times what
 * running it did.
 *
 * Sharing a statement is safe as long as no caller changes how it returns rows (`pluck`, `raw`,
 * `expand`, `safeIntegers`) or leaves it open (an `iterate` not run to its end): those would reach
 * the next caller of the same text. Nothing under `src/main` uses them, and
 * `test/preparedStatements.test.ts` fails if a file starts to. SQLite compiles a kept statement
 * again by itself when the schema changes.
 */
function prepareOnce(db: DB): void {
  const compile = db.prepare.bind(db);
  const kept = new Map<string, ReturnType<DB['prepare']>>();
  db.prepare = ((sql: string) => {
    let statement = kept.get(sql);
    if (!statement) {
      if (kept.size >= MAX_KEPT_STATEMENTS) kept.clear();
      kept.set(sql, (statement = compile(sql)));
    }
    return statement;
  }) as DB['prepare'];
}

export function openDatabase(path: string): DB {
  ownerOnly(path);
  const db = new Database(path);
  db.pragma('journal_mode = WAL');
  db.pragma('busy_timeout = 5000');
  migrate(db);
  db.pragma('foreign_keys = ON');
  prepareOnce(db);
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
  // Seed models are inserted once (a deleted one stays deleted via its tombstone); their
  // display names follow releases unless the user created the row. Prices come from the
  // bundled table below.
  const upsertModel = db.prepare(`
    INSERT INTO models (provider, id, display_name, context_window, source, added_at)
    SELECT @provider, @id, @displayName, @contextWindow, 'seed', NULL
    WHERE NOT EXISTS (SELECT 1 FROM model_tombstones t WHERE t.provider = @provider AND t.id = @id)
    ON CONFLICT (provider, id) DO UPDATE SET
      display_name = CASE WHEN models.source = 'seed' THEN excluded.display_name ELSE models.display_name END,
      context_window = COALESCE(excluded.context_window, models.context_window)`);
  const insertSetting = db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)');
  db.transaction(() => {
    for (const m of SEED_MODELS) upsertModel.run(m);
    applyPriceBundle(db, loadPriceBundle());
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
    // The on-call investigator follows its shipped text until the user edits it (never edited =
    // created_at equals updated_at), so prompt fixes reach existing installs.
    const inv = BUILTIN_PERSONAS.find((p) => p.key === 'on-call-investigator')!;
    db.prepare("UPDATE personas SET system_prompt = ? WHERE builtin_key = 'on-call-investigator' AND created_at = updated_at AND system_prompt != ?").run(
      inv.systemPrompt,
      inv.systemPrompt,
    );
    // One global default pipeline, seeded once; repos may override it.
    if (!db.prepare('SELECT 1 FROM pipelines LIMIT 1').get()) createPipelinesRepo(db).pipelines.seedDefault();
    // The Default runbook catches every alert no other runbook matches.
    createRunbooksRepo(db).runbooks.seedDefault(now);
    // The core profile starts as a template (headings and hints only), once; clearing it sticks.
    if (!db.prepare("SELECT 1 FROM settings WHERE key = 'brain_profile_seeded'").get()) {
      createProfileRepo(db).brainProfile.set(PROFILE_TEMPLATE, now);
      insertSetting.run('brain_profile_seeded', '1');
    }
  })();
}
