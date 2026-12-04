-- Migration 20 (Phase 2.7): custom skills written once and synced to each place that can run
-- them (the Anthropic org via an API account's key, or a Claude Code / Codex account's
-- config dir), plus the skills picked per conversation.
CREATE TABLE skills (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL UNIQUE,
  description TEXT NOT NULL,
  body_md     TEXT NOT NULL,
  files_json  TEXT NOT NULL DEFAULT '[]',
  enabled     INTEGER NOT NULL DEFAULT 1,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);

-- target: 'anthropic:<account id>' (uploaded with that API key) or 'cli:<account id>'
-- (written to that account's CLAUDE_CONFIG_DIR / CODEX_HOME skills folder).
CREATE TABLE skill_syncs (
  skill_id  TEXT NOT NULL REFERENCES skills(id) ON DELETE CASCADE,
  target    TEXT NOT NULL,
  remote_id TEXT,
  version   TEXT,
  synced_at INTEGER,
  status    TEXT NOT NULL CHECK (status IN ('ok', 'error', 'stale')),
  error     TEXT,
  PRIMARY KEY (skill_id, target)
);

ALTER TABLE conversations ADD COLUMN skills_json TEXT NOT NULL DEFAULT '[]';
