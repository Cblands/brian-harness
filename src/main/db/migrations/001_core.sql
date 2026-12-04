-- Migration 1: Phase 1 core (accounts, models, personas, chat, usage, notifications, search).
-- Later phases append migrations in db.ts (agents, integrations, proposals, brain, ...).
-- All ids are ULIDs; all timestamps are epoch milliseconds.

CREATE TABLE accounts (
  id                TEXT PRIMARY KEY,
  provider          TEXT NOT NULL CHECK (provider IN ('anthropic', 'openai')),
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

-- API keys encrypted with Electron safeStorage (Keychain-backed). Never plaintext on disk.
CREATE TABLE secrets (
  account_id TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  ciphertext BLOB NOT NULL
);

-- Prices are USD per million tokens. cache_write_price is an addition to the plan's
-- schema: Anthropic bills cache writes at 1.25x input, which cache_price can't express.
CREATE TABLE models (
  id                TEXT PRIMARY KEY,
  provider          TEXT NOT NULL CHECK (provider IN ('anthropic', 'openai')),
  display_name      TEXT NOT NULL,
  in_price          REAL,
  out_price         REAL,
  cache_price       REAL,
  cache_write_price REAL,
  context_window    INTEGER,
  source            TEXT NOT NULL DEFAULT 'seed' CHECK (source IN ('seed', 'api', 'user'))
);

CREATE TABLE personas (
  id            TEXT PRIMARY KEY,
  name          TEXT NOT NULL,
  system_prompt TEXT NOT NULL DEFAULT '',
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
);

CREATE TABLE conversations (
  id                 TEXT PRIMARY KEY,
  title              TEXT NOT NULL DEFAULT 'New chat',
  persona_id         TEXT REFERENCES personas(id) ON DELETE SET NULL,
  default_account_id TEXT REFERENCES accounts(id) ON DELETE SET NULL,
  default_model_id   TEXT,
  archived           INTEGER NOT NULL DEFAULT 0,
  created_at         INTEGER NOT NULL,
  updated_at         INTEGER NOT NULL
);
CREATE INDEX conversations_recent ON conversations (archived, updated_at DESC);

CREATE TABLE messages (
  id                 TEXT PRIMARY KEY,
  conversation_id    TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  seq                INTEGER NOT NULL,
  role               TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'system')),
  content_json       TEXT NOT NULL,
  account_id         TEXT REFERENCES accounts(id) ON DELETE SET NULL,
  model_id           TEXT,
  backend_session_id TEXT,
  status             TEXT NOT NULL CHECK (status IN ('pending', 'streaming', 'complete', 'error', 'aborted')),
  error_text         TEXT,
  meta_json          TEXT NOT NULL DEFAULT '{}',
  created_at         INTEGER NOT NULL,
  UNIQUE (conversation_id, seq)
);

-- Plain-text body extracted from content_json by the repo layer (JSON blocks can't be
-- indexed by a trigger cleanly). Kept in sync on message complete/delete.
CREATE VIRTUAL TABLE messages_fts USING fts5 (
  body,
  message_id UNINDEXED,
  conversation_id UNINDEXED,
  tokenize = 'porter unicode61'
);

CREATE TABLE usage_events (
  id          TEXT PRIMARY KEY,
  message_id  TEXT REFERENCES messages(id) ON DELETE SET NULL,
  account_id  TEXT REFERENCES accounts(id) ON DELETE SET NULL,
  model_id    TEXT,
  input       INTEGER NOT NULL DEFAULT 0,
  output      INTEGER NOT NULL DEFAULT 0,
  cache_read  INTEGER NOT NULL DEFAULT 0,
  cache_write INTEGER NOT NULL DEFAULT 0,
  cost_usd    REAL NOT NULL DEFAULT 0,
  cost_source TEXT NOT NULL CHECK (cost_source IN ('reported', 'computed', 'estimated', 'unpriced')),
  raw_json    TEXT,
  created_at  INTEGER NOT NULL
);
CREATE INDEX usage_events_account_time ON usage_events (account_id, created_at);
CREATE INDEX usage_events_time ON usage_events (created_at);

CREATE TABLE rate_limit_windows (
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL,
  resets_at  INTEGER,
  remaining  REAL,
  status     TEXT,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (account_id, kind)
);

-- Also the P1 inbox source. dedupe_key makes "notify once" idempotent (e.g. budget 80%
-- per account per period).
CREATE TABLE notifications (
  id            TEXT PRIMARY KEY,
  source_kind   TEXT NOT NULL,
  source_id     TEXT,
  dedupe_key    TEXT UNIQUE,
  title         TEXT NOT NULL,
  body          TEXT NOT NULL DEFAULT '',
  target_json   TEXT,
  created_at    INTEGER NOT NULL,
  read_at       INTEGER,
  snoozed_until INTEGER
);
CREATE INDEX notifications_open ON notifications (read_at, created_at DESC);

CREATE TABLE settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
