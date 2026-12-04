-- How a review ran: 'agent' (Claude Code in a read-only checkout of the PR head) or 'diff'
-- (one model turn over the diff only).
ALTER TABLE pr_reviews ADD COLUMN mode TEXT;
-- The diff cap's old 60k default truncated most real PRs; move installs still on it to 200k.
UPDATE settings SET value = '200000' WHERE key = 'github_max_diff_chars' AND value = '60000';
