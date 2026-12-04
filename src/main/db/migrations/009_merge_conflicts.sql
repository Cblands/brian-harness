-- Migration 9: merge readiness per PR, and agent-driven conflict resolutions.

-- GitHub mergeStateStatus (CLEAN, BLOCKED, BEHIND, DIRTY, UNSTABLE, HAS_HOOKS, DRAFT, UNKNOWN)
-- and the viewer's default merge method for the repo (MERGE, SQUASH, REBASE).
ALTER TABLE prs ADD COLUMN merge_state TEXT;
ALTER TABLE prs ADD COLUMN merge_method TEXT;

-- A conflict resolution runs an agent in a throwaway worktree, commits a merge of the base
-- branch locally, and waits for the user to push (status 'ready'). Nothing reaches GitHub
-- until 'pushed'.
CREATE TABLE conflict_resolutions (
  id            TEXT PRIMARY KEY,
  pr_id         TEXT NOT NULL REFERENCES prs(id) ON DELETE CASCADE,
  head_ref      TEXT NOT NULL,
  base_ref      TEXT NOT NULL,
  head_sha      TEXT,
  repo_path     TEXT,
  worktree_path TEXT,
  note_id       TEXT REFERENCES brain_notes(id) ON DELETE SET NULL,
  account_id    TEXT REFERENCES accounts(id) ON DELETE SET NULL,
  model_id      TEXT,
  status        TEXT NOT NULL CHECK (status IN ('running', 'ready', 'clean', 'pushed', 'discarded', 'error')),
  error_text    TEXT,
  files_json    TEXT NOT NULL DEFAULT '[]',
  progress      TEXT,
  created_at    INTEGER NOT NULL,
  finished_at   INTEGER,
  pushed_at     INTEGER
);
CREATE INDEX conflict_resolutions_pr ON conflict_resolutions (pr_id, created_at DESC);
