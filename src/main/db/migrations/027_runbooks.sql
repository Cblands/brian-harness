-- Migration 27 (Phase 5.3): runbooks the investigation agent follows. The first enabled
-- runbook (by position) whose match rules all hold wins; the built-in Default (is_default)
-- catches the rest and can't be deleted.
CREATE TABLE runbooks (
  id                      TEXT PRIMARY KEY,
  name                    TEXT NOT NULL,
  match_json              TEXT NOT NULL DEFAULT '{}',
  body_md                 TEXT NOT NULL,
  log_env                 TEXT,
  enabled                 INTEGER NOT NULL DEFAULT 1,
  reinvestigate_on_update INTEGER NOT NULL DEFAULT 0,
  auto_close              INTEGER NOT NULL DEFAULT 0,
  is_default              INTEGER NOT NULL DEFAULT 0,
  position                INTEGER NOT NULL DEFAULT 0,
  created_at              INTEGER NOT NULL,
  updated_at              INTEGER NOT NULL
);
CREATE UNIQUE INDEX runbooks_default ON runbooks (is_default) WHERE is_default = 1;
