-- Migration 2 (Phase 1.5): providers become data; models keyed by (provider, id).
-- Runs with foreign_keys OFF (see db.ts) because accounts and models are rebuilt to drop
-- their provider CHECK constraints; foreign_key_check runs before commit.

CREATE TABLE providers (
  id         TEXT PRIMARY KEY,
  label      TEXT NOT NULL,
  family     TEXT NOT NULL CHECK (family IN ('anthropic', 'openai')),
  base_url   TEXT,
  builtin    INTEGER NOT NULL DEFAULT 0,
  enabled    INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL DEFAULT 0
);
INSERT INTO providers (id, label, family, base_url, builtin, enabled) VALUES
  ('anthropic', 'Anthropic', 'anthropic', NULL, 1, 1),
  ('openai', 'OpenAI', 'openai', NULL, 1, 1);

CREATE TABLE accounts_new (
  id                TEXT PRIMARY KEY,
  provider          TEXT NOT NULL REFERENCES providers(id),
  kind              TEXT NOT NULL CHECK (kind IN ('api', 'cli')),
  label             TEXT NOT NULL,
  config_json       TEXT NOT NULL DEFAULT '{}',
  enabled           INTEGER NOT NULL DEFAULT 1,
  priority          INTEGER NOT NULL DEFAULT 100,
  cooldown_until    INTEGER,
  cooldown_reason   TEXT,
  budget_usd_period REAL,
  budget_period     TEXT NOT NULL DEFAULT 'month' CHECK (budget_period IN ('day', 'week', 'month')),
  created_at        INTEGER NOT NULL
);
INSERT INTO accounts_new (id, provider, kind, label, config_json, enabled, priority, cooldown_until, cooldown_reason,
                          budget_usd_period, budget_period, created_at)
  SELECT id, provider, kind, label, config_json, enabled, priority, cooldown_until, cooldown_reason,
         budget_usd_period, budget_period, created_at FROM accounts;
DROP TABLE accounts;
ALTER TABLE accounts_new RENAME TO accounts;

-- Same model id may exist under several providers (e.g. gpt-5.5 on OpenAI and a proxy).
CREATE TABLE models_new (
  provider          TEXT NOT NULL REFERENCES providers(id),
  id                TEXT NOT NULL,
  display_name      TEXT NOT NULL,
  in_price          REAL,
  out_price         REAL,
  cache_price       REAL,
  cache_write_price REAL,
  context_window    INTEGER,
  source            TEXT NOT NULL DEFAULT 'seed' CHECK (source IN ('seed', 'api', 'user')),
  enabled           INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (provider, id)
);
INSERT INTO models_new (provider, id, display_name, in_price, out_price, cache_price, cache_write_price, context_window, source)
  SELECT provider, id, display_name, in_price, out_price, cache_price, cache_write_price, context_window, source FROM models;
DROP TABLE models;
ALTER TABLE models_new RENAME TO models;

-- Seed models the user deleted; the startup seed skips these so deletes stick.
CREATE TABLE model_tombstones (
  provider TEXT NOT NULL,
  id       TEXT NOT NULL,
  PRIMARY KEY (provider, id)
);

-- Per-turn picker default now names the provider, since model ids aren't globally unique.
ALTER TABLE conversations ADD COLUMN default_provider_id TEXT;
UPDATE conversations SET default_provider_id = CASE
  WHEN default_model_id IS NULL THEN NULL
  WHEN default_model_id LIKE 'claude%' THEN 'anthropic'
  ELSE 'openai' END;
