# Addendum 2026-09-29: Inbox noise — tiers, coalescing, auto-resolve, mutes

_Written 2026-09-29._

Evidence: 65 inbox items in 22 h. 14 of 20 approval/comment items were from bots (cursor
re-approves on every push: 5 items on one PR); 18 were merged / new-team-PR FYIs; 15 review
requests across 15 PRs in a day (likely team-slug requests). The inbox must be an exception
queue, not an activity feed.

## Hotfix (do now, before Phase 2)
1. **Bot actors filtered from attention.** Approvals, comments and review-requested events
   whose actor is a Bot account (same detection as the PR list) never create attention
   items. Bot comments on **my** PRs update one coalesced row per PR: "N bot comments
   awaiting comment review" with a **Review comments** action (existing job); `pr.new_comment`
   is still emitted for Phase 2 agents. Bot approvals: at most one Activity row per
   (pr, reviewer), updated in place, never re-raised per push.
2. **Two tiers.** `notifications.tier TEXT CHECK IN ('attention','activity') DEFAULT
   'attention'`. Tray badge and popover count **attention only**; Inbox shows Attention
   first and a collapsed Activity section with its own count. Default mapping:
   - attention: review requested **directly to me**; **any event on a starred teammate's
     PR** (new PR, approved, comments, review requested); changes requested on mine; human
     comments on mine; CI failed; merge conflict; review ready; comment review ready;
     bot-comments-awaiting-review row on mine; proposals (P2).
   - activity: team-slug review requests; new team PR (non-starred); human approvals on
     mine; merged; closed; bot approval rows.
   - When an approval makes my PR mergeable, raise one attention item "ready to merge"
     (existing merge badge decides), replacing the approval activity row.
3. Settings › GitHub: per event kind a three-way control **attention / activity / off**,
   seeded with the mapping above; "starred teammates → attention" as a separate switch,
   default on.
4. "Seen" and "Open" keep marking items read as today; no change.

## Phase 2 inbox work (fold into 2.8)
- **One row per PR.** Inbox rows keyed by `(source_kind_prefix, source_id)`; new events
  update the row's title, body ("approved by A, 2 new comments, CI failed"), tier (highest
  wins) and `updated_at`; native banner only when the tier rises to attention or a new
  attention-kind event arrives. Event history in `notification_events(row_id, kind,
  marker, at)` for the row's drawer.
- **Auto-resolve on state change**, evaluated on every poll: merged/closed resolves all
  rows for the PR; a new head SHA resolves CI-failed and merge-conflict rows; a resolved
  thread leaves the comments count; my submitted review resolves review-requested; a
  comment review run resolves the bot-comments row.
- **Mutes**: `mutes(kind pr|repo|author, value, until NULL|ts)`; muted sources create
  activity rows only (never attention, never banners). Actions on rows and in the PR
  drawer: Mute PR / repo / author for 1 day / 1 week / forever. **Quiet hours** setting
  (default 19:00–08:00 local and weekends): banners suppressed, items still accrue.
- **Learn**: Metrics "Inbox" panel: per kind, raised vs opened vs resolved-without-opening
  over 30 days. Kinds with < 20% opened and ≥ 10 raised get a one-line suggestion in
  Settings › GitHub ("You rarely open 'Merged' — move to Activity / Off").

## Verify
- Seed via `scripts/fake-gh.mjs`: a cursor approval twice on one PR → one activity row;
  a coderabbit comment on mine → coalesced bot-comments attention row with a Review
  comments button; a starred teammate opens a PR → attention; team-slug review request →
  activity; direct request → attention.
- Badge equals attention count only. Fake-merge a PR → all its rows resolve. Quiet hours:
  no banner, count still rises.
