-- Migration 19 (Phase 2.6): the tools picked in a conversation's composer, remembered per
-- conversation (registry names).
ALTER TABLE conversations ADD COLUMN tools_json TEXT NOT NULL DEFAULT '[]';
