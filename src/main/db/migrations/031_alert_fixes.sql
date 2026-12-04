-- Migration 31: fixes for real alerts. A powerful model plans a fix in read-only checkouts of the
-- incident's repos; the user's click implements it per repo (tests gate the commit) and opens a
-- draft PR per repo. Runbooks may name the repos their service lives in.
CREATE TABLE alert_fixes (
  id               TEXT PRIMARY KEY,
  incident_id      TEXT,
  alert_id         TEXT NOT NULL,
  investigation_id TEXT,
  status           TEXT NOT NULL CHECK (status IN ('planning', 'planned', 'no_fix', 'implementing', 'opened', 'failed', 'stopped')),
  trigger          TEXT NOT NULL DEFAULT 'manual',
  account_id       TEXT,
  model_id         TEXT,
  note_id          TEXT,
  plan_json        TEXT NOT NULL DEFAULT '{}',
  prs_json         TEXT NOT NULL DEFAULT '[]',
  process_id       TEXT,
  error_text       TEXT,
  cost_usd         REAL NOT NULL DEFAULT 0,
  created_at       INTEGER NOT NULL,
  updated_at       INTEGER NOT NULL
);
CREATE INDEX alert_fixes_incident ON alert_fixes (incident_id, created_at DESC);
CREATE INDEX alert_fixes_alert ON alert_fixes (alert_id, created_at DESC);
ALTER TABLE runbooks ADD COLUMN repos_json TEXT NOT NULL DEFAULT '[]';
