-- Migration 41: repos a review of this repo always looks at (read-only checkouts of their default
-- branch), besides the ones the diff names. JSON array of owner/repo.
ALTER TABLE repos ADD COLUMN related_json TEXT NOT NULL DEFAULT '[]';
