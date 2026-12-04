-- Migration 3 (Phase 1.5 metrics): one generic log of app activity, written only by the
-- main process at the point an action completes. Metrics are derived at query time.
CREATE TABLE app_events (
  id         TEXT PRIMARY KEY,
  kind       TEXT NOT NULL,
  ref_kind   TEXT,
  ref_id     TEXT,
  account_id TEXT,
  model_id   TEXT,
  meta_json  TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL
);
CREATE INDEX app_events_kind_time ON app_events (kind, created_at);
CREATE INDEX app_events_time ON app_events (created_at);
