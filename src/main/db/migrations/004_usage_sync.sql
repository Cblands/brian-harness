-- Migration 4: sync subscription limits and provider-reported spend.

-- Windows now come from two places: live stream events during turns ('stream') and the
-- periodic usage sync ('sync'). label is the human name ("Week (Fable)").
ALTER TABLE rate_limit_windows ADD COLUMN label TEXT;
ALTER TABLE rate_limit_windows ADD COLUMN source TEXT;

-- Last sync attempt per account. as_of = when the provider data was observed (for Codex
-- that is the account's last turn, which can be older than synced_at).
CREATE TABLE usage_sync (
  account_id      TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  synced_at       INTEGER NOT NULL,
  status          TEXT NOT NULL CHECK (status IN ('ok', 'error', 'unsupported', 'no_data')),
  detail          TEXT,
  as_of           INTEGER,
  org_spend_usd   REAL,
  org_spend_since INTEGER
);

-- Optional organization admin keys (Anthropic sk-ant-admin…, OpenAI sk-admin…) for
-- provider-reported spend. Encrypted like secrets; never used for chat.
CREATE TABLE admin_secrets (
  account_id TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  ciphertext BLOB NOT NULL
);
