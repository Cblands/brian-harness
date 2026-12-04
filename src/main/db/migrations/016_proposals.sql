-- Migration 16 (Phase 2.2): every write goes through a proposal, which the autonomy dial
-- either leaves for approval, executes at once, or refuses. title and snoozed_until are
-- additions to the plan's columns (inbox row text; snooze like other inbox items).
CREATE TABLE action_proposals (
  id            TEXT PRIMARY KEY,
  task_kind     TEXT NOT NULL,
  integration   TEXT NOT NULL,
  title         TEXT NOT NULL,
  action_json   TEXT NOT NULL,
  preview_md    TEXT NOT NULL DEFAULT '',
  -- chat | agent | pr_review | comment_review | conflict | pr (merge/close from the PR row)
  source_kind   TEXT NOT NULL,
  source_id     TEXT,
  agent_id      TEXT,
  actor         TEXT NOT NULL DEFAULT 'user' CHECK (actor IN ('user', 'agent')),
  status        TEXT NOT NULL CHECK (status IN ('proposed', 'approved', 'executing', 'executed', 'rejected', 'failed', 'expired')),
  result_json   TEXT,
  error_text    TEXT,
  created_at    INTEGER NOT NULL,
  decided_at    INTEGER,
  executed_at   INTEGER,
  expires_at    INTEGER,
  snoozed_until INTEGER
);
CREATE INDEX action_proposals_status ON action_proposals (status, created_at DESC);
CREATE INDEX action_proposals_source ON action_proposals (source_kind, source_id);
