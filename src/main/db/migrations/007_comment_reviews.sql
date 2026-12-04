-- Migration 7: unresolved review threads per PR, AI comment reviews on my PRs with
-- performable actions, and the audit log for every write Brian makes to an integration.

ALTER TABLE prs ADD COLUMN unresolved_threads INTEGER;
ALTER TABLE prs ADD COLUMN threads_checked_at INTEGER;

CREATE TABLE pr_comment_reviews (
  id              TEXT PRIMARY KEY,
  pr_id           TEXT NOT NULL REFERENCES prs(id) ON DELETE CASCADE,
  head_sha        TEXT,
  note_id         TEXT REFERENCES brain_notes(id) ON DELETE SET NULL,
  account_id      TEXT REFERENCES accounts(id) ON DELETE SET NULL,
  model_id        TEXT,
  conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
  status          TEXT NOT NULL CHECK (status IN ('running', 'done', 'error')),
  error_text      TEXT,
  -- Snapshot of the unresolved threads the review saw, and the recommended actions
  -- (with per-action execution state once performed).
  threads_json    TEXT NOT NULL DEFAULT '[]',
  actions_json    TEXT NOT NULL DEFAULT '[]',
  created_at      INTEGER NOT NULL,
  finished_at     INTEGER
);
CREATE INDEX pr_comment_reviews_pr ON pr_comment_reviews (pr_id, created_at DESC);

-- Every write to an external system (plan: "Every action audit-logged").
CREATE TABLE audit_log (
  id          TEXT PRIMARY KEY,
  actor       TEXT NOT NULL CHECK (actor IN ('user', 'agent')),
  task_kind   TEXT NOT NULL,
  integration TEXT NOT NULL,
  action_json TEXT NOT NULL,
  proposal_id TEXT,
  result      TEXT NOT NULL CHECK (result IN ('ok', 'error')),
  detail      TEXT,
  at          INTEGER NOT NULL
);
CREATE INDEX audit_log_time ON audit_log (at DESC);
