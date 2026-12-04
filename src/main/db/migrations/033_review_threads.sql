-- Migration 33: review follow-up. One row per comment Brian posted for me on someone's PR
-- (matched to its GitHub thread on the next poll), and the per-PR watch state that paces checks.
CREATE TABLE review_threads (
  id                TEXT PRIMARY KEY,
  pr_id             TEXT NOT NULL,
  review_id         TEXT NOT NULL,
  draft_comment_id  TEXT,
  thread_id         TEXT,
  path              TEXT,
  line              INTEGER,
  body              TEXT NOT NULL,
  severity          TEXT,
  kind              TEXT,
  state             TEXT NOT NULL DEFAULT 'waiting',
  verdict           TEXT,
  note              TEXT,
  draft             TEXT,
  suggest_resolve   INTEGER NOT NULL DEFAULT 0,
  resolved_by       TEXT,
  is_resolved       INTEGER NOT NULL DEFAULT 0,
  comments_json     TEXT NOT NULL DEFAULT '[]',
  seen_count        INTEGER NOT NULL DEFAULT 1,
  checked_head      TEXT,
  created_at        INTEGER NOT NULL,
  updated_at        INTEGER NOT NULL
);
CREATE INDEX review_threads_pr ON review_threads (pr_id, state);
CREATE UNIQUE INDEX review_threads_thread ON review_threads (thread_id) WHERE thread_id IS NOT NULL;

CREATE TABLE review_watches (
  pr_id             TEXT PRIMARY KEY,
  head              TEXT,
  head_changed_at   INTEGER,
  checked_head      TEXT,
  checks_day        TEXT,
  checks_today      INTEGER NOT NULL DEFAULT 0,
  last_polled_at    INTEGER,
  last_checked_at   INTEGER,
  last_error        TEXT,
  outside_changes   INTEGER NOT NULL DEFAULT 0,
  closed            INTEGER NOT NULL DEFAULT 0
);
