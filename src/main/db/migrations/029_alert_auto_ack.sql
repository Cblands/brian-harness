-- Migration 29: when Brian acknowledged an alert automatically (I was on call), for the On-call
-- view and the ack latency.
ALTER TABLE alerts ADD COLUMN auto_acked_at INTEGER;
