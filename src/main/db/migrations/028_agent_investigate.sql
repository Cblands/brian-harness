-- Migration 28 (Phase 5.4): agents may also 'investigate' (run the on-call investigation for the
-- event's alert). SQLite can't change a CHECK in place, so the table is rebuilt (foreign keys are
-- off while migrating; agent_runs keeps referencing agents by name).
CREATE TABLE agents_new (
  id              TEXT PRIMARY KEY,
  name            TEXT NOT NULL,
  enabled         INTEGER NOT NULL DEFAULT 0,
  trigger_json    TEXT NOT NULL,
  prompt          TEXT NOT NULL DEFAULT '',
  persona_id      TEXT REFERENCES personas(id) ON DELETE SET NULL,
  provider_id     TEXT,
  account_id      TEXT REFERENCES accounts(id) ON DELETE SET NULL,
  model_id        TEXT,
  tools_json      TEXT NOT NULL DEFAULT '[]',
  skills_json     TEXT NOT NULL DEFAULT '[]',
  trusted         INTEGER NOT NULL DEFAULT 0,
  action          TEXT NOT NULL DEFAULT 'turn' CHECK (action IN ('turn', 'pr_review', 'investigate')),
  seed_key        TEXT UNIQUE,
  conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
  last_run_at     INTEGER,
  next_run_at     INTEGER,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL
);
INSERT INTO agents_new (id, name, enabled, trigger_json, prompt, persona_id, provider_id, account_id, model_id, tools_json, skills_json, trusted, action, seed_key,
  conversation_id, last_run_at, next_run_at, created_at, updated_at)
SELECT id, name, enabled, trigger_json, prompt, persona_id, provider_id, account_id, model_id, tools_json, skills_json, trusted, action, seed_key,
  conversation_id, last_run_at, next_run_at, created_at, updated_at FROM agents;
DROP TABLE agents;
ALTER TABLE agents_new RENAME TO agents;
