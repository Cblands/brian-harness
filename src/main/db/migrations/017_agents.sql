-- Migration 17 (Phase 2.3): agents (generalised cron + PR events) and their runs.
-- Additions to the plan's columns: agents.action ('turn' = one model turn; 'pr_review' = run
-- the existing PR review job for the event's PR), agents.seed_key (built-in examples),
-- agent_runs.seen_at / snoozed_until (the run's inbox row), prs.labels_json (event filters).
CREATE TABLE agents (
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
  action          TEXT NOT NULL DEFAULT 'turn' CHECK (action IN ('turn', 'pr_review')),
  seed_key        TEXT UNIQUE,
  conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
  last_run_at     INTEGER,
  next_run_at     INTEGER,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL
);

CREATE TABLE agent_runs (
  id              TEXT PRIMARY KEY,
  agent_id        TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  trigger_json    TEXT NOT NULL,
  process_id      TEXT,
  conversation_id TEXT,
  message_id      TEXT,
  status          TEXT NOT NULL CHECK (status IN ('pending', 'running', 'done', 'error', 'stopped')),
  needs_attention INTEGER NOT NULL DEFAULT 0,
  summary         TEXT,
  error_text      TEXT,
  started_at      INTEGER NOT NULL,
  finished_at     INTEGER,
  seen_at         INTEGER,
  snoozed_until   INTEGER
);
CREATE INDEX agent_runs_agent ON agent_runs (agent_id, started_at DESC);
CREATE INDEX agent_runs_attention ON agent_runs (needs_attention, seen_at);

ALTER TABLE prs ADD COLUMN labels_json TEXT;
