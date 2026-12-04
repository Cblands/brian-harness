-- Migration 35 (Phase 3.2): digests, one per scope (repo:<slug>, alert:<runbook id>, agent:<id>).
-- source_version is the newest source timestamp the digest covers; the text is mirrored as a
-- brain note of kind 'digest' (note_id) so search and auto-context find it.
CREATE TABLE brain_digests (
  scope          TEXT PRIMARY KEY,
  label          TEXT NOT NULL,
  content        TEXT NOT NULL,
  source_version INTEGER NOT NULL,
  tokens         INTEGER NOT NULL,
  note_id        TEXT REFERENCES brain_notes(id) ON DELETE SET NULL,
  updated_at     INTEGER NOT NULL
);
