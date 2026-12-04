-- Background processes (reviews, comment reviews and actions, conflict resolutions) with
-- their logs, for the Processes tab. Pruned to the most recent few hundred at startup.
CREATE TABLE processes (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  pr_id TEXT,
  title TEXT NOT NULL,
  detail TEXT,
  target_json TEXT,
  args_json TEXT,
  status TEXT NOT NULL CHECK (status IN ('pending', 'running', 'completed', 'failed', 'stopped')),
  progress TEXT,
  error_text TEXT,
  account_id TEXT,
  model_id TEXT,
  created_at INTEGER NOT NULL,
  started_at INTEGER,
  finished_at INTEGER
);
CREATE INDEX processes_created ON processes (created_at DESC);
CREATE INDEX processes_status ON processes (status);

CREATE TABLE process_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  process_id TEXT NOT NULL REFERENCES processes(id) ON DELETE CASCADE,
  at INTEGER NOT NULL,
  level TEXT NOT NULL CHECK (level IN ('info', 'warn', 'error', 'agent', 'tool')),
  text TEXT NOT NULL
);
CREATE INDEX process_logs_process ON process_logs (process_id, id);

-- Backfill finished work from before this table existed, so older failures show their error
-- (and the Processes "why?" link has something to open). No args: retry from the PR row.
INSERT INTO processes (id, kind, pr_id, title, detail, target_json, status, error_text, account_id, model_id, created_at, started_at, finished_at)
SELECT r.id, 'pr_review', r.pr_id, 'Review ' || r.pr_id, p.title, json_object('view', 'prReview', 'reviewId', r.id),
       CASE WHEN r.status = 'done' THEN 'completed' WHEN r.error_text = 'Stopped by you' THEN 'stopped' ELSE 'failed' END,
       CASE WHEN r.status = 'done' THEN NULL ELSE r.error_text END, r.account_id, r.model_id, r.created_at, r.created_at, COALESCE(r.finished_at, r.created_at)
FROM pr_reviews r LEFT JOIN prs p ON p.id = r.pr_id WHERE r.status != 'running';

INSERT INTO processes (id, kind, pr_id, title, detail, target_json, status, error_text, account_id, model_id, created_at, started_at, finished_at)
SELECT r.id, 'comment_review', r.pr_id, 'Comment review ' || r.pr_id, p.title, json_object('view', 'prCommentReview', 'id', r.id),
       CASE WHEN r.status = 'done' THEN 'completed' WHEN r.error_text = 'Stopped by you' THEN 'stopped' ELSE 'failed' END,
       CASE WHEN r.status = 'done' THEN NULL ELSE r.error_text END, r.account_id, r.model_id, r.created_at, r.created_at, COALESCE(r.finished_at, r.created_at)
FROM pr_comment_reviews r LEFT JOIN prs p ON p.id = r.pr_id WHERE r.status != 'running';

INSERT INTO processes (id, kind, pr_id, title, detail, target_json, status, error_text, account_id, model_id, created_at, started_at, finished_at)
SELECT r.id, 'conflict_resolution', r.pr_id, 'Resolve conflicts ' || r.pr_id, p.title, json_object('view', 'conflictResolution', 'id', r.id),
       CASE WHEN r.status != 'error' THEN 'completed' WHEN r.error_text = 'Stopped by you' THEN 'stopped' ELSE 'failed' END,
       CASE WHEN r.status = 'error' THEN r.error_text ELSE NULL END, r.account_id, r.model_id, r.created_at, r.created_at, COALESCE(r.finished_at, r.created_at)
FROM conflict_resolutions r LEFT JOIN prs p ON p.id = r.pr_id WHERE r.status != 'running';

INSERT INTO process_logs (process_id, at, level, text)
SELECT id, created_at, 'info', 'Ran before process logs existed; only the outcome was recorded' FROM processes;
INSERT INTO process_logs (process_id, at, level, text)
SELECT id, finished_at, 'error', error_text FROM processes WHERE status = 'failed' AND error_text IS NOT NULL;
