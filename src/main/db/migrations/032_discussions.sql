-- Migration 32: discussions. A chat with the agent behind one of its outputs (a review, an
-- investigation, a fix plan, …): a normal conversation seeded with the run's prompt and output,
-- the agent's persona, tools and model, and (for code) a read-only checkout. Update Findings
-- writes a new output next to the old one (versions).
CREATE TABLE discussions (
  id              TEXT PRIMARY KEY,
  kind            TEXT NOT NULL,
  ref_id          TEXT NOT NULL,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  title           TEXT NOT NULL,
  versions_json   TEXT NOT NULL DEFAULT '[]',
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL
);
CREATE UNIQUE INDEX discussions_ref ON discussions (kind, ref_id);
CREATE UNIQUE INDEX discussions_conversation ON discussions (conversation_id);
