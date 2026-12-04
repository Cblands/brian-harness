-- Migration 23 (Phase 2.5): PR pipelines on my own PRs, and the repos Brian works in.
-- Additions to the plan's columns: pipelines.seed_key/updated_at; pipeline_runs keeps a
-- snapshot of the pipeline it started with (pipeline_json), why it waits (wait_reason), the
-- engine's carried state (state_json) and its Inbox row's seen_at; stage runs record cycle,
-- provider/account/model and how they were chosen, cost, a summary, and the worktree plus
-- local commit of apply/CI-fix stages waiting for their push.
CREATE TABLE pipelines (
  id             TEXT PRIMARY KEY,
  name           TEXT NOT NULL,
  is_default     INTEGER NOT NULL DEFAULT 0,
  stages_json    TEXT NOT NULL,
  max_fix_cycles INTEGER NOT NULL DEFAULT 2,
  auto_start     INTEGER NOT NULL DEFAULT 0,
  diversity      INTEGER NOT NULL DEFAULT 1,
  budget_usd     REAL,
  seed_key       TEXT UNIQUE,
  created_at     INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL
);

CREATE TABLE repos (
  id             TEXT PRIMARY KEY,
  github_slug    TEXT NOT NULL UNIQUE COLLATE NOCASE,
  local_path     TEXT,
  default_branch TEXT,
  test_command   TEXT,
  lint_command   TEXT,
  setup_command  TEXT,
  pipeline_id    TEXT REFERENCES pipelines(id) ON DELETE SET NULL,
  created_at     INTEGER NOT NULL
);

-- The repo → local checkout mapping moves here from Settings › GitHub.
INSERT INTO repos (id, github_slug, local_path, created_at)
SELECT lower(hex(randomblob(13))), j.key, j.value, CAST(strftime('%s', 'now') AS INTEGER) * 1000
FROM json_each(COALESCE((SELECT value FROM settings WHERE key = 'github_local_repos' AND json_valid(value) AND json_type(value) = 'object'), '{}')) AS j
WHERE j.type = 'text' AND j.value != '';
UPDATE settings SET value = '{}' WHERE key = 'github_local_repos';

CREATE TABLE pipeline_runs (
  id             TEXT PRIMARY KEY,
  pipeline_id    TEXT REFERENCES pipelines(id) ON DELETE SET NULL,
  pipeline_json  TEXT NOT NULL,
  pr_id          TEXT NOT NULL,
  status         TEXT NOT NULL CHECK (status IN ('running', 'paused', 'waiting_approval', 'done', 'failed', 'stopped')),
  current_stage  INTEGER NOT NULL DEFAULT 0,
  cycle          INTEGER NOT NULL DEFAULT 0,
  cost_usd       REAL NOT NULL DEFAULT 0,
  wait_reason    TEXT,
  state_json     TEXT NOT NULL DEFAULT '{}',
  summary        TEXT,
  seen_at        INTEGER,
  started_at     INTEGER NOT NULL,
  finished_at    INTEGER
);
CREATE INDEX pipeline_runs_pr ON pipeline_runs (pr_id, started_at DESC);
CREATE INDEX pipeline_runs_status ON pipeline_runs (status);

CREATE TABLE pipeline_stage_runs (
  id             TEXT PRIMARY KEY,
  run_id         TEXT NOT NULL REFERENCES pipeline_runs(id) ON DELETE CASCADE,
  stage_index    INTEGER NOT NULL,
  stage_kind     TEXT NOT NULL,
  pass           INTEGER NOT NULL DEFAULT 1,
  cycle          INTEGER NOT NULL DEFAULT 0,
  status         TEXT NOT NULL CHECK (status IN ('running', 'waiting', 'done', 'failed', 'stopped', 'skipped')),
  process_id     TEXT,
  note_id        TEXT,
  proposal_id    TEXT,
  findings_json  TEXT,
  provider_id    TEXT,
  account_id     TEXT,
  model_id       TEXT,
  choice         TEXT,
  cost_usd       REAL NOT NULL DEFAULT 0,
  summary        TEXT,
  error_text     TEXT,
  repo_path      TEXT,
  worktree_path  TEXT,
  head_sha       TEXT,
  started_at     INTEGER NOT NULL,
  finished_at    INTEGER
);
CREATE INDEX pipeline_stage_runs_run ON pipeline_stage_runs (run_id, started_at);
