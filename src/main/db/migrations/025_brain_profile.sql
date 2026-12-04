-- Migration 25 (Phase 5.0, brain-lite): the core profile, one row per Markdown "## " section
-- in document order. It is fed into every chat turn's system prompt (base → profile → persona).
CREATE TABLE brain_profile (
  section    TEXT PRIMARY KEY,
  position   INTEGER NOT NULL,
  content    TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
