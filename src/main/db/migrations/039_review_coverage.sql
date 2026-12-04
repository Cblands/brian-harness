-- Migration 39: which changed files an agent review actually read (full coverage). JSON
-- {required, read, unread[], followUp}; null for diff-only reviews and older rows.
ALTER TABLE pr_reviews ADD COLUMN coverage_json TEXT;
