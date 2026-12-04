-- Migration 34 (Phase 3.1): retrieval. Which note chunks have embeddings, from which model and
-- note version; the vectors themselves live in a sqlite-vec vec0 table (brain_vec_<dim>) made at
-- runtime when the extension loads, so the schema works without it. Auto-context switches for
-- chat conversations (composer toggle) and agents.
CREATE TABLE brain_embeddings (
  chunk_id        TEXT PRIMARY KEY,
  note_id         TEXT NOT NULL REFERENCES brain_notes(id) ON DELETE CASCADE,
  chunk           INTEGER NOT NULL,
  model           TEXT NOT NULL,
  dim             INTEGER NOT NULL,
  note_updated_at INTEGER NOT NULL,
  created_at      INTEGER NOT NULL
);
CREATE INDEX brain_embeddings_note ON brain_embeddings (note_id);
ALTER TABLE conversations ADD COLUMN auto_context INTEGER NOT NULL DEFAULT 1;
ALTER TABLE agents ADD COLUMN context_mode TEXT NOT NULL DEFAULT 'auto';
