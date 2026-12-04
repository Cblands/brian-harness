-- When Brian itself changed a PR (merged/closed it, pushed a conflict resolution). A poll that
-- started before that moment carries a stale snapshot and must not overwrite it.
ALTER TABLE prs ADD COLUMN local_change_at INTEGER;
