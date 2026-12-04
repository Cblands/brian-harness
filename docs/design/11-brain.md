# Phase 3 brief (2026-10-14) — brain: caching, retrieval, digests, consolidation, briefs

_Written 2026-10-14._

_Implemented 2026-10-14. README "Brain (Phase 3)", ["Deviations"](../decisions.md) and CHANGELOG are authoritative where they differ._
Goal: every chat turn and agent run gets the right context at the lowest token cost, and
Brian accumulates knowledge from its own work (reviews, pipelines, investigations) without
the owner curating it. Build lean: FTS + embeddings + three digest scopes + one nightly
agent. Nothing here changes autonomy; the brain only reads and writes local notes.

## What exists to build on
- `brain_profile` + Settings › Profile editor (5.0), fed into `buildSystemPrompt`'s profile
  slot. `brain_notes` (kinds review, validation, apply_report, investigation, service…) with
  FTS5; tools `brain_search` (FTS only), `brain_get`, `brain_put`. Settings
  `embedding_account_id`, `cheap_provider_id/cheap_model_id`. Agents + cron scheduler,
  jobs, inbox, metrics (`brain_*` kinds declared). Editable proposed reviews (draft vs
  posted text available). Known gaps to close here: no Anthropic prompt caching; no context
  trimming for small-window models.

## 3.0 Context cost (closes two known gaps)
- **Anthropic prompt caching**: mark the stable prefix with `cache_control` — tools block,
  then system (base + profile + persona), then the oldest conversation turns at a
  breakpoint that moves forward every N turns (max 4 breakpoints). Keep the prefix
  byte-stable: no timestamps or per-turn data before the last breakpoint; injected
  retrieval goes **after** it (in the latest user turn). Record `cache_read`/`cache_write`
  already in `usage_events`; Usage view gets a "cache hit %" column per account/model.
- **Context trimming**: before a turn, estimate tokens (SDK count endpoint for Anthropic,
  heuristic for others); if over the model's `context_window` minus output headroom, drop
  oldest middle turns and insert one system line "[earlier turns omitted: N messages]";
  never drop the system prefix or the last 6 turns. Show a small notice in the UI.

## 3.1 Retrieval
- `sqlite-vec` extension loaded in `db.ts` (ship the binary via the npm package; verify it
  loads inside the packaged app like the MCP server does). `brain_embeddings(note_id PK,
  model, dim, vector)` virtual table; embeddings via the `embedding_account_id` (OpenAI
  `text-embedding-3-small`, 1536 dims; chunk notes > 1,500 tokens with overlap and store
  per-chunk rows). **Setting `brain_embeddings_enabled` (default on only when an embedding
  account exists)**; with it off everything stays FTS-only. Never embed `secrets`, API
  payloads, or tool results — only `brain_notes` bodies.
- Backfill job (Ongoing) over existing notes; embed-on-write afterwards (queued, cheap).
- `brain_search(query, kinds?, limit)` becomes **hybrid**: FTS5 BM25 + vector cosine,
  fused by reciprocal rank; returns id, kind, title, snippet, score, `source_ref`.
- **Auto-context**: for chat (toggle in composer, default on) and agents (`context: auto`
  default), retrieve top-k notes for the current prompt (k ≤ 8, ≤ 4k tokens, min score),
  render as a "Relevant notes" block appended to the latest user message, and show a
  collapsible "Context used" strip in the transcript naming each note. Tracked as
  `brain_retrieval` (meta: k, tokens, sources).
- Note kinds extended: `note`, `person`, `service`, `decision`, `exemplar`, `episodic`
  (+ existing). **Brain** nav entry: search box (hybrid), notes browser by kind, editor,
  Profile tab (moved from Settings), Digests tab, "Context used" log. Suggested people and
  services from data already in Brian (GitHub teammates/stars, repos, runbooks, alert
  sources) appear as one-click "add as note" suggestions — never auto-created.

## 3.2 Digests (three scopes only)
- `brain_digests(scope PK, content, source_version, tokens, updated_at)`. Scopes:
  `repo:<slug>` (open PRs, recent merges, recurring review findings, pipeline outcomes),
  `alert:<runbook_id>` (recent alerts, verdicts, causes, what fixed them),
  `agent:<id>` (what the agent did lately, failures).
- Refresh = cheap-tier turn over the scope's rows since `source_version`, producing ≤ 300
  tokens; triggered when the source changes and ≥ 1 h since last refresh, run via jobs.
  Digests are retrievable like notes (indexed in FTS and embeddings) and the brief agents
  read them directly.

## 3.3 Episodic notes and nightly consolidation
- After each pipeline run, investigation, posted review follow-up, and agent run: a
  cheap-tier call writes 1–3 lines "what was learned" (`kind=episodic`, `source_ref`,
  `scope`), skipped when the model answers "nothing new".
- **Voice exemplars**: when the owner edits a drafted review/reply before posting, store
  the pair (draft, posted) as `kind=exemplar` with a one-line "what changed" from the cheap
  tier. `brain_search` for exemplars is injected into review/reply drafting prompts (≤ 3).
- Built-in agent **Nightly consolidation** (cron 03:30 local, enabled): merges duplicate
  episodic notes per scope, deletes ones superseded by newer facts, and promotes facts
  seen ≥ 3 times into **profile suggestions** (a review list in the Brain view; applying one
  edits the profile — never automatic). Writes a short run report note. Budget-capped.

## 3.4 Morning brief and end-of-day report (moved from P4)
- Built-in agents, cron (defaults 08:30 and 17:30 local weekdays, editable, enabled by
  default): read digests, open attention items, proposals awaiting approval, pipelines in
  flight, alerts investigated, PRs needing me, budget status; produce a Markdown note
  (`kind=note`, title dated) and one inbox item. EOD adds "what Brian did today" from
  `app_events` and `audit_log`, and "what it needs from you". Tone from the profile's voice.

## 3.5 Metrics and settings
- Brain panel in Metrics: notes by kind, retrievals/day, avg tokens injected, cache hit %,
  estimated tokens saved by caching and trimming, consolidation merges/deletes.
- Settings › Brain: embeddings on/off, embedding account, auto-context default, k and
  token caps, digest scopes on/off, consolidation schedule, exemplar capture on/off.

## Verify
- Same long API conversation twice: second turn shows `cache_read` > 0 and Usage shows the
  hit %. Move a 300k-token chat to Haiku: the turn succeeds with the omission notice.
- Backfill embeds all existing notes (Ongoing shows progress); hybrid search for a phrase
  absent from any title but present in an investigation body returns it in the top 3; with
  embeddings off the same query falls back to FTS without error.
- Chat about a repo that has a digest: "Context used" lists the digest; `brain_retrieval`
  tracked. Agents with `context: auto` show the same in their conversation.
- Edit a drafted review before posting → exemplar note exists; next review draft on the
  same repo cites it in "Context used".
- Run consolidation on seeded duplicates → merged count > 0, a profile suggestion appears,
  applying it edits the profile. Morning brief at a test time produces a note + inbox item
  that names open proposals and a pipeline in flight. Portability test passes.
