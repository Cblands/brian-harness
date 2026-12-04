-- Migration 37 (Phase 3.3/3.4): built-in brain agents (nightly consolidation, morning brief,
-- end-of-day report) add agent actions. The CHECK on agents.action is dropped (the code validates
-- it), so later actions need no rebuild; foreign keys are off while migrating.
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
  action          TEXT NOT NULL DEFAULT 'turn',
  context_mode    TEXT NOT NULL DEFAULT 'auto',
  seed_key        TEXT UNIQUE,
  conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
  last_run_at     INTEGER,
  next_run_at     INTEGER,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL
);
INSERT INTO agents_new (id, name, enabled, trigger_json, prompt, persona_id, provider_id, account_id, model_id, tools_json, skills_json, trusted, action, context_mode,
  seed_key, conversation_id, last_run_at, next_run_at, created_at, updated_at)
SELECT id, name, enabled, trigger_json, prompt, persona_id, provider_id, account_id, model_id, tools_json, skills_json, trusted, action, context_mode,
  seed_key, conversation_id, last_run_at, next_run_at, created_at, updated_at FROM agents;
DROP TABLE agents;
ALTER TABLE agents_new RENAME TO agents;

-- Facts the nightly consolidation saw at least three times, proposed as profile lines. Applying one
-- edits the profile; nothing is applied by itself.
CREATE TABLE brain_profile_suggestions (
  id            TEXT PRIMARY KEY,
  section       TEXT NOT NULL,
  text          TEXT NOT NULL,
  evidence_json TEXT NOT NULL DEFAULT '[]',
  status        TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'applied', 'dismissed')),
  run_id        TEXT,
  created_at    INTEGER NOT NULL,
  decided_at    INTEGER
);
CREATE INDEX brain_profile_suggestions_status ON brain_profile_suggestions (status, created_at DESC);
