-- Migration 46: code work that starts from a GitHub issue. One row is one attempt at one issue:
-- a plan written from the issue, then (on the user's click) a change made in a worktree, tested and
-- committed, then a proposal to push it and open a draft pull request. `issue_json` is the issue as
-- it was read when the work started, so the plan and the change are made from the same text.
-- `worktree` and `repo_path` are set only while a commit waits to be pushed.
CREATE TABLE issue_work (
  id             TEXT PRIMARY KEY,
  repo           TEXT NOT NULL,
  number         INTEGER NOT NULL,
  issue_json     TEXT NOT NULL,
  status         TEXT NOT NULL,
  trigger        TEXT NOT NULL DEFAULT 'manual',
  account_id     TEXT,
  model_id       TEXT,
  plan_json      TEXT NOT NULL DEFAULT '{}',
  plan_note_id   TEXT,
  report_note_id TEXT,
  base           TEXT,
  branch         TEXT,
  commit_sha     TEXT,
  worktree       TEXT,
  repo_path      TEXT,
  pr_url         TEXT,
  process_id     TEXT,
  error_text     TEXT,
  cost_usd       REAL NOT NULL DEFAULT 0,
  created_at     INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL
);
CREATE INDEX issue_work_issue ON issue_work (repo, number, created_at DESC);
CREATE INDEX issue_work_recent ON issue_work (created_at DESC);
