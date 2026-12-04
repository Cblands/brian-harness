-- Migration 36 (Phase 3.3): a note's scope (repo:<slug>, alert:<runbook id>, agent:<id>), so
-- episodic notes and exemplars can be read and consolidated per scope.
ALTER TABLE brain_notes ADD COLUMN scope TEXT;
CREATE INDEX brain_notes_scope ON brain_notes (scope, kind, updated_at DESC);
