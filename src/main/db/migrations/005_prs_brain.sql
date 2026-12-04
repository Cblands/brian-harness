-- Migration 5 (Phase 1.6): GitHub PRs, local AI reviews, and the first brain table.

-- One row per PR seen by the GitHub monitor. id = "owner/repo#number". Rows that stop
-- matching any query (merged, closed, no longer requested) get closed_at and drop out.
CREATE TABLE prs (
  id                  TEXT PRIMARY KEY,
  repo                TEXT NOT NULL,
  number              INTEGER NOT NULL,
  title               TEXT NOT NULL,
  url                 TEXT NOT NULL,
  author_login        TEXT,
  is_mine             INTEGER NOT NULL DEFAULT 0,
  in_team             INTEGER NOT NULL DEFAULT 0,
  is_draft            INTEGER NOT NULL DEFAULT 0,
  review_decision     TEXT,
  my_review_requested INTEGER NOT NULL DEFAULT 0,
  ci_state            TEXT,
  additions           INTEGER,
  deletions           INTEGER,
  changed_files       INTEGER,
  head_ref            TEXT,
  base_ref            TEXT,
  head_sha            TEXT,
  mergeable           TEXT,
  created_at          INTEGER NOT NULL,
  updated_at          INTEGER NOT NULL,
  last_seen_at        INTEGER NOT NULL,
  closed_at           INTEGER
);
CREATE INDEX prs_open ON prs (closed_at, updated_at DESC);

-- The brain (Phase 3 extends this table; kind 'review' is the first kind).
CREATE TABLE brain_notes (
  id         TEXT PRIMARY KEY,
  kind       TEXT NOT NULL,
  title      TEXT NOT NULL,
  body       TEXT NOT NULL,
  source_ref TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX brain_notes_kind ON brain_notes (kind, updated_at DESC);
CREATE VIRTUAL TABLE brain_notes_fts USING fts5 (
  title,
  body,
  note_id UNINDEXED,
  kind UNINDEXED,
  tokenize = 'porter unicode61'
);

CREATE TABLE pr_reviews (
  id              TEXT PRIMARY KEY,
  pr_id           TEXT NOT NULL REFERENCES prs(id) ON DELETE CASCADE,
  head_sha        TEXT,
  note_id         TEXT REFERENCES brain_notes(id) ON DELETE SET NULL,
  account_id      TEXT REFERENCES accounts(id) ON DELETE SET NULL,
  model_id        TEXT,
  persona_id      TEXT REFERENCES personas(id) ON DELETE SET NULL,
  conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
  status          TEXT NOT NULL CHECK (status IN ('running', 'done', 'error')),
  error_text      TEXT,
  truncated       INTEGER NOT NULL DEFAULT 0,
  created_at      INTEGER NOT NULL,
  finished_at     INTEGER
);
CREATE INDEX pr_reviews_pr ON pr_reviews (pr_id, created_at DESC);

-- Built-in personas (e.g. 'code-review-engineer'): editable, not deletable, found by key
-- even if renamed.
ALTER TABLE personas ADD COLUMN builtin_key TEXT;
CREATE UNIQUE INDEX personas_builtin_key ON personas (builtin_key) WHERE builtin_key IS NOT NULL;
