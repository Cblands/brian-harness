-- Migration 21 (Phase 2.8 inbox work): mutes, and when an item was opened (for the Metrics
-- "Inbox" panel: raised vs opened vs resolved without opening).
CREATE TABLE mutes (
  id         TEXT PRIMARY KEY,
  kind       TEXT NOT NULL CHECK (kind IN ('pr', 'repo', 'author')),
  value      TEXT NOT NULL,
  until      INTEGER,
  created_at INTEGER NOT NULL,
  UNIQUE (kind, value)
);

ALTER TABLE notifications ADD COLUMN opened_at INTEGER;
