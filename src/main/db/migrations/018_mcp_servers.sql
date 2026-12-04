-- Migration 18 (Phase 2.5): external MCP servers (stdio and remote HTTP with OAuth).
-- auth_json holds OAuth metadata only (issuer/discovery, client_id, redirect port); tokens,
-- client secrets and env values marked secret live encrypted in mcp_secrets, keyed
-- mcp:<server id>:<name> (the accounts-bound secrets table can't hold them).
CREATE TABLE mcp_servers (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL UNIQUE,
  transport   TEXT NOT NULL CHECK (transport IN ('stdio', 'http')),
  command     TEXT,
  args_json   TEXT NOT NULL DEFAULT '[]',
  env_json    TEXT NOT NULL DEFAULT '[]',
  url         TEXT,
  enabled     INTEGER NOT NULL DEFAULT 1,
  auth_json   TEXT,
  status      TEXT NOT NULL DEFAULT 'disconnected',
  last_error  TEXT,
  tools_json  TEXT NOT NULL DEFAULT '[]',
  created_at  INTEGER NOT NULL
);

CREATE TABLE mcp_secrets (
  key        TEXT PRIMARY KEY,
  ciphertext BLOB NOT NULL
);
