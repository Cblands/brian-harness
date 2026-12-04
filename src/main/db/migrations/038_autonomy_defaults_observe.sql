-- Migration 38 (2026-10-14): every task kind now ships at Observe (the seeds in
-- src/shared/autonomy.ts changed; github.thread_reply, github.thread_resolve, github.pr_approve,
-- github.open_pr and brain.write used to start higher). Levels on existing installs are left
-- exactly as they are: no task_types row is touched here, and the startup seed only inserts
-- missing kinds. Installs that already have accounts have made their start, so the one-time
-- first-run choice (Observe, or import a teammate's settings) is recorded as done for them.
INSERT OR IGNORE INTO settings (key, value)
SELECT 'first_run_choice', 'existing_install' WHERE EXISTS (SELECT 1 FROM accounts);
