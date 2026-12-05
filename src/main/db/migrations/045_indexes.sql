-- Migration 45: indexes for two lookups that read a whole table.
--
-- At startup, messages left 'pending' or 'streaming' by a quit are marked aborted. Without an
-- index that reads every message ever stored. The index holds only unfinished messages, so it
-- is nearly always empty.
CREATE INDEX messages_unfinished ON messages (status) WHERE status IN ('pending', 'streaming');

-- The On-call view lists open alerts and alerts closed in the last day. alerts_open covers the
-- first half; the second half had no index, so the whole table was read on every load.
CREATE INDEX alerts_closed ON alerts (closed_at) WHERE closed_at IS NOT NULL;

-- The Inbox lists agent runs that were flagged or failed and not seen yet, and counts them for
-- the badge on every change. agent_runs_attention cannot serve that (it has no entry for a run
-- that failed without a flag), so every run ever made was read. This index holds only the runs
-- the Inbox shows.
CREATE INDEX agent_runs_unseen ON agent_runs (started_at DESC) WHERE seen_at IS NULL AND (needs_attention = 1 OR status = 'error');
