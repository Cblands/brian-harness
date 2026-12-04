-- Postable drafts for local PR reviews: the proposed GitHub review (overall comment, inline
-- comments anchored to diff lines, event) and what was posted.
ALTER TABLE pr_reviews ADD COLUMN draft_json TEXT;
ALTER TABLE pr_reviews ADD COLUMN posted_at INTEGER;
ALTER TABLE pr_reviews ADD COLUMN posted_url TEXT;
ALTER TABLE pr_reviews ADD COLUMN posted_event TEXT;
