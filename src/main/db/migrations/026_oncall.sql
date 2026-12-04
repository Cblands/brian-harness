-- Migration 26 (Phase 5.1): OpsGenie alerts as Brian last saw them, their notes and logs, and
-- the investigations run on them. The alert row is also its Inbox row (seen_at, snoozed_until).
CREATE TABLE alerts (
  id              TEXT PRIMARY KEY,
  tiny_id         TEXT,
  alias           TEXT,
  message         TEXT NOT NULL,
  description     TEXT,
  priority        TEXT NOT NULL CHECK (priority IN ('P1', 'P2', 'P3', 'P4', 'P5')),
  status          TEXT NOT NULL CHECK (status IN ('open', 'closed')),
  acknowledged    INTEGER NOT NULL DEFAULT 0,
  acknowledged_by TEXT,
  owner           TEXT,
  responders_json TEXT NOT NULL DEFAULT '[]',
  tags_json       TEXT NOT NULL DEFAULT '[]',
  source          TEXT,
  details_json    TEXT NOT NULL DEFAULT '{}',
  entity          TEXT,
  count           INTEGER,
  scope           TEXT CHECK (scope IS NULL OR scope IN ('mine', 'team')),
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL,
  last_seen_at    INTEGER NOT NULL,
  closed_at       INTEGER,
  detail_at       INTEGER,
  seen_at         INTEGER,
  snoozed_until   INTEGER
);
CREATE INDEX alerts_open ON alerts (status, scope, created_at DESC);
CREATE INDEX alerts_alias ON alerts (alias);

CREATE TABLE alert_notes (
  alert_id   TEXT NOT NULL REFERENCES alerts(id) ON DELETE CASCADE,
  ord        TEXT NOT NULL,
  owner      TEXT,
  note       TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (alert_id, ord)
);

CREATE TABLE alert_logs (
  alert_id   TEXT NOT NULL REFERENCES alerts(id) ON DELETE CASCADE,
  ord        TEXT NOT NULL,
  owner      TEXT,
  log        TEXT NOT NULL,
  type       TEXT,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (alert_id, ord)
);

CREATE TABLE investigations (
  id           TEXT PRIMARY KEY,
  alert_id     TEXT NOT NULL REFERENCES alerts(id) ON DELETE CASCADE,
  runbook_id   TEXT,
  process_id   TEXT,
  note_id      TEXT REFERENCES brain_notes(id) ON DELETE SET NULL,
  status       TEXT NOT NULL CHECK (status IN ('running', 'done', 'error', 'stopped')),
  verdict      TEXT CHECK (verdict IS NULL OR verdict IN ('noise', 'known', 'needs_human', 'unknown')),
  confidence   TEXT CHECK (confidence IS NULL OR confidence IN ('low', 'med', 'high')),
  cause        TEXT,
  first_action TEXT,
  acknowledge  INTEGER,
  cost_usd     REAL NOT NULL DEFAULT 0,
  tool_calls   INTEGER NOT NULL DEFAULT 0,
  account_id   TEXT,
  model_id     TEXT,
  trigger      TEXT NOT NULL DEFAULT 'manual',
  error_text   TEXT,
  started_at   INTEGER NOT NULL,
  finished_at  INTEGER
);
CREATE INDEX investigations_alert ON investigations (alert_id, started_at DESC);
