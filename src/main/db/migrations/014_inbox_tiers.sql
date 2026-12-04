-- Inbox tiers (PLAN.md "Inbox noise" hotfix): attention counts toward the badge; activity is
-- a quiet, collapsed section. updated_at/meta_json let a row be updated in place
-- (coalesced bot comments, one bot-approval row per reviewer).
ALTER TABLE notifications ADD COLUMN tier TEXT NOT NULL DEFAULT 'attention' CHECK (tier IN ('attention', 'activity'));
ALTER TABLE notifications ADD COLUMN updated_at INTEGER;
ALTER TABLE notifications ADD COLUMN meta_json TEXT;
-- Open items of kinds that now default to activity move there (FYIs, not work).
UPDATE notifications SET tier = 'activity'
WHERE read_at IS NULL AND source_kind IN ('pr_merged', 'pr_closed', 'pr_new_team_pr', 'pr_approved');
