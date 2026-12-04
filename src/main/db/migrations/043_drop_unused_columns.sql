-- Migration 43: drops columns nothing reads or writes any more. Snooze left the Inbox (no row
-- can be snoozed), alerts are no longer Inbox rows (their seen_at went with that), and the raw
-- provider usage payload was stored but never read. No index, trigger or view names these columns.
ALTER TABLE notifications DROP COLUMN snoozed_until;
ALTER TABLE action_proposals DROP COLUMN snoozed_until;
ALTER TABLE agent_runs DROP COLUMN snoozed_until;
ALTER TABLE alerts DROP COLUMN snoozed_until;
ALTER TABLE alerts DROP COLUMN seen_at;
ALTER TABLE usage_events DROP COLUMN raw_json;
