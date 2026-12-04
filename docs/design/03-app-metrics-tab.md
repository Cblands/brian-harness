# Addendum 2026-09-28: App metrics tab (part of Phase 1.5)

_Written 2026-09-28._

Goal: show how much the harness itself is used, distinct from model token usage. One
generic event log, one view. No other scope changes.

## Data
- `app_events(id TEXT PK, kind TEXT NOT NULL, ref_kind TEXT, ref_id TEXT, account_id TEXT,
  model_id TEXT, meta_json TEXT NOT NULL DEFAULT '{}', created_at INTEGER NOT NULL)` with
  an index on `(kind, created_at)`.
- One helper in main, `track(kind, {refKind, refId, accountId, modelId, meta})`, called at
  the point where the action completes. Never from the renderer.
- Event kinds are a shared string union in `src/shared/types.ts`, added to as phases land:
  - P1 now: `chat_turn`, `account_failover`, `model_switch`, `conversation_created`,
    `persona_used`, `search_run`, `budget_alert`.
  - P2: `agent_run`, `proposal_created`, `proposal_approved`, `proposal_rejected`,
    `mcp_tool_call`.
  - P3: `brain_note_created`, `brain_retrieval`.
  - P4: `slack_thread_flagged`, `slack_draft_created`, `slack_draft_sent_unedited`,
    `slack_draft_sent_edited`, `email_categorized`, `email_labeled`, `brief_generated`.
  - P5: `alert_flagged`, `alert_investigated`, `alert_acked`, `investigation_time_to_finding_ms`
    (meta carries the duration).
  - P6: `pr_opened`, `pr_review_drafted`, `pr_review_posted`, `review_comment_addressed`,
    `ticket_picked_up`.
- Metrics derived at query time, not stored: days active per week, draft acceptance rate
  (`sent_unedited / (sent_unedited + sent_edited)`), median time to first finding,
  proposals approved vs rejected, turns per account and per provider.

## View
- New nav entry **Metrics** (after Usage). Range picker: 7d / 30d / 90d / all.
- Top row of tiles: days active, chat turns, drafts created, PRs opened, PRs reviewed,
  alerts investigated. Tiles for kinds with zero events in range still render as 0 so the
  page is meaningful from day one.
- Below: a table of every event kind with count in range and a 12-bucket bar strip
  (inline divs, no chart library), plus the derived rates listed above when their inputs exist.
- Breakdown toggle: by provider / by account / by model for `chat_turn` and `agent_run`.
- IPC: `metrics:summary({from, to})` → `{ tiles, kinds[], derived, breakdowns }`.
- Usage tab stays about tokens and cost; Metrics is about activity. Cross-link both ways.

## Verify
- Send three chat turns switching model once and forcing one failover: Metrics shows
  `chat_turn` 3, `model_switch` 1, `account_failover` 1, days active 1.
- Range 7d vs all: counts differ after inserting a backdated test event.
- Zero-state: fresh profile renders all tiles at 0 without errors.
