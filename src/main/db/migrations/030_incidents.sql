-- Migration 30: incidents. Alerts that are the same thing (same source and the same message once
-- numbers, ids and hosts are blanked) within a time window are one incident; only an incident's
-- first alert is investigated. An investigation may merge its incident into another one.
CREATE TABLE incidents (
  id               TEXT PRIMARY KEY,
  fingerprint      TEXT NOT NULL,
  title            TEXT NOT NULL,
  status           TEXT NOT NULL CHECK (status IN ('open', 'resolved', 'merged')),
  merged_into      TEXT,
  priority         TEXT NOT NULL,
  alert_count      INTEGER NOT NULL DEFAULT 0,
  first_alert_id   TEXT NOT NULL,
  investigation_id TEXT,
  skipped_reason   TEXT,
  first_at         INTEGER NOT NULL,
  last_at          INTEGER NOT NULL,
  resolved_at      INTEGER
);
CREATE INDEX incidents_open ON incidents (status, fingerprint, last_at);
ALTER TABLE alerts ADD COLUMN incident_id TEXT;
CREATE INDEX alerts_incident ON alerts (incident_id);
