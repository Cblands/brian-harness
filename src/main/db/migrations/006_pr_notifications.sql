-- Migration 6 (Phase 1.6): PR change notifications.

-- Activity baselines per PR so the poller can diff "what changed since last poll".
ALTER TABLE prs ADD COLUMN node_id TEXT;
ALTER TABLE prs ADD COLUMN comment_count INTEGER;
ALTER TABLE prs ADD COLUMN review_comment_count INTEGER;
ALTER TABLE prs ADD COLUMN last_comment_id TEXT;
ALTER TABLE prs ADD COLUMN last_comment_at INTEGER;
ALTER TABLE prs ADD COLUMN last_review_id TEXT;
ALTER TABLE prs ADD COLUMN last_review_at INTEGER;
-- Set once activity has been fetched for the PR (baseline recorded).
ALTER TABLE prs ADD COLUMN activity_at INTEGER;
-- merged | closed, once a PR drops out of the open set.
ALTER TABLE prs ADD COLUMN final_state TEXT;

-- Low-priority items (merged/closed) render muted and resolve themselves after a while.
ALTER TABLE notifications ADD COLUMN priority TEXT NOT NULL DEFAULT 'normal';
ALTER TABLE notifications ADD COLUMN auto_resolve_at INTEGER;
CREATE INDEX notifications_source ON notifications (source_id, read_at);
