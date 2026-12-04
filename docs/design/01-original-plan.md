# Original plan: a local macOS desktop app

_Written 2026-09-28. The Phases section carries later revisions, dated inline._

## Context
A single local app replacing the juggling of AI providers, accounts, and work feeds.
It must chat with Anthropic and OpenAI models, switch provider/model/account mid-conversation,
track usage per account, run scheduled or event-triggered model "agents", and monitor Slack,
Gmail, and OpsGenie with model-generated drafts, categories, and investigations. Anything
needing a human lands in one attention inbox. Lean by design: nothing ships unless it serves
one of those goals.

## Decisions (agreed 2026-09-28; do not relitigate)
- **Stack**: Electron + TypeScript + React (Vite), SQLite, macOS only.
- **Providers**: Anthropic, OpenAI. Account kinds: **API key** (SDK) and **subscription**
  (spawn `claude -p` / `codex exec`). **Multiple subscription accounts per provider day 1**
  (today: several Claude Max, one ChatGPT). Policy: prefer subscriptions, auto fail over to
  API keys on usage limits.
- **Home screen = attention inbox** across chat, agents, Slack, email, alerts; snooze/resolve.
- **Tray**: dock app + menu-bar icon with attention count; click opens a compact inbox popover
  with quick actions and a link to the full window. Day 1.
- **Agents** (generalized cron): trigger = cron OR event (new alert, mention, email match).
  Prompt + persona + model/account + tools. Output to a chat thread; may notify.
- **Tools** (read-only Slack/Gmail/OpsGenie/CloudWatch/New Relic/web) available in chat and
  agents via a shipped stdio MCP server; plus a **local MCP client** for arbitrary servers
  (Atlassian, an internal MCP server).
- **Write actions** exist behind **per-integration RO/WR toggles, default RO**. In WR, every
  write (Slack post, OpsGenie ack/note, Gmail label) is a *proposal* in the inbox executed on
  approval; agents can be flagged trusted to skip approval.
- **Slack**: personal app, user token; DMs, mentions, chosen channels. Drafts on demand via
  button; auto-draft only for user rules. Posting a reply is a WR action.
- **Gmail**: Workspace, OAuth. Deterministic rules first (sender/domain/list headers), model
  categorizes the remainder. Labeling is a WR action.
- **On-call**: OpsGenie behind `OnCallProvider` (REST EOL Apr 2027). **Runbooks** per alert
  type drive investigation. Log sources behind `LogSource`: OpsGenie notes/logs, **CloudWatch**
  (via `~/.aws` profiles + SSO), **New Relic** (User API key + account ID, NerdGraph/NRQL).
- **Usage**: tokens/cost per account; **budgets** with 80% notification; subscription
  rate-limit window display.
- **Personas** (system prompts) per conversation, reusable by agents.
- **Search**: SQLite FTS5 over conversations and monitor items.
- Deferred: Gemini, Ollama.

### Reframed goal (2026-09-28): perform the base job, escalate exceptions
- **Base job in scope**: Slack replies/follow-ups, email triage/replies, on-call investigation
  and first response, code work (Jira ticket → repo → PR, review responses).
- **Systems**: Slack, Gmail, OpsGenie, **GitHub** (PRs, reviews, CI), **Jira**, **Confluence**,
  **Google Calendar**. Jira/Confluence via the existing Atlassian MCP through the MCP client.
- **Autonomy dial per task type**: `observe → propose → act_with_approval → act_and_report`.
  **Default `observe` (read-only) for every task type**; day 1 stance is "propose everything".
  Every action audit-logged (`audit_log`).
- **Brain** (tiered, token-efficient):
  1. *Core profile* (~1–2k tokens, `brain_profile`): identity, teams, owned services, voice
     rules. Stable prefix on every call → Anthropic `cache_control` / OpenAI auto-cache; CLI
     accounts get it via `--append-system-prompt-file` and resumed sessions.
  2. *Retrieval* (`brain_notes` with FTS5 + `sqlite-vec` embeddings via OpenAI
     `text-embedding-3-small`): notes, people, service catalog, decisions, investigations,
     sent-message exemplars. Tools `brain.search/get/put`; per-run retrieval cap ~4k tokens.
  3. *Digests* (`brain_digests`): per channel/service/alert-type summaries refreshed by a cheap
     model only when the source changes; agents read digests, not history.
  4. *Episodic notes*: after each run a cheap model writes a 2-line "learned" note; nightly
     consolidation agent merges/prunes; draft-vs-sent diffs become voice notes.
  Seed: one-time backfill of sent Slack/Gmail messages for voice; notes editable in-app.
- **Cheap model tier** setting (Haiku / OpenAI mini) for classification, digests, consolidation.
- **Coding agents**: agent kind `code` runs `claude`/`codex` with tools enabled inside a git
  worktree of a configured repo; output = branch + PR proposal (GitHub via `gh`/Octokit).
- **Closed loop**: morning brief and end-of-day report agents; inbox = exception queue.

## Stack choices (one line each)
- `electron-vite` — one config for main/preload/renderer; handles native externals.
- `better-sqlite3` (WAL) + FTS5 — sync, main-process only; `electron-rebuild` on postinstall.
- Electron `safeStorage` — Keychain-backed encryption; ciphertext in `secrets` table.
- `croner` — pure TS scheduler with `nextRun()`.
- `zod` — validate IPC payloads and every CLI NDJSON line.
- `zustand` — renderer state. `@anthropic-ai/sdk`, `openai` — official streaming SDKs.
- `@slack/web-api`; `google-auth-library` + `@googleapis/gmail`; `fetch` for OpsGenie/New Relic;
  `@aws-sdk/client-cloudwatch-logs` + `@aws-sdk/credential-providers` (`fromSSO`/`fromIni`).
- `@modelcontextprotocol/sdk` server + client; mirror the `src/{index,tools}.ts` of an
  existing internal MCP server.

## Repo layout
```
src/main/    index.ts, tray.ts, db/{schema.sql,db.ts,repos.ts}, secrets.ts,
             backends/{types,registry,anthropic-api,openai-api,claude-cli,codex-cli}.ts,
             chat/{orchestrator,accountPolicy,transcript}.ts,
             agents/{scheduler,triggers,runner}.ts,
             integrations/{slack,gmail,opsgenie,cloudwatch,newrelic}/{client,monitor,tools,writes}.ts,
             mcp/{server.ts (stdio, read-only tools), client.ts (external servers)},
             actions/proposals.ts (WR approval queue), notifications.ts, ipc/*.ts
src/preload/ index.ts
src/renderer/ App.tsx, stores/, views/{Inbox,Chat,Accounts,Usage,Agents,Integrations,Personas,Search},
             popover/ (tray window)
src/shared/  types.ts, ipc.ts
```

## Data model (SQLite, ULID ids)
- `accounts(id, provider, kind api|cli, label, config_json, enabled, priority, cooldown_until,
  budget_usd_period, budget_period)`, `secrets(account_id, ciphertext)`
- `models(id, provider, display_name, in_price, out_price, cache_price, context_window, source)`
- `personas(id, name, system_prompt)`
- `conversations(id, title, persona_id, default_account_id, default_model_id, archived, updated_at)`
- `messages(id, conversation_id, seq, role, content_json, account_id, model_id,
  backend_session_id, status, error_text)` + FTS5 `messages_fts`
- `usage_events(id, message_id, account_id, model_id, input, output, cache_read, cache_write,
  cost_usd, cost_source, raw_json)`, `rate_limit_windows(account_id, kind, resets_at, remaining)`
- `agents(id, name, trigger_json {cron|event}, prompt, persona_id, account_id, model_id,
  tools_json, trusted, conversation_id, enabled, next_run_at)`, `agent_runs`
- `integrations(kind, mode ro|wr, config_json, status, last_polled_at)`
- `monitor_items(id, kind slack|gmail|opsgenie, external_id, title, category, draft_text,
  payload_json, needs_attention, snoozed_until, resolved_at)` + FTS5, plus `slack_thread`,
  `email`, `email_rule`, `alert`, `runbook(alert_match, steps_json)`, `investigation`
- `action_proposals(id, integration, action_json, source_kind, source_id, status
  proposed|approved|executed|rejected|failed, result_json)`
- `notifications(id, source_kind, source_id, title, body, read_at)`
- `mcp_servers(id, name, command, args_json, env_ref, enabled)`
- `task_types(kind, autonomy observe|propose|act_with_approval|act_and_report)` — default `observe`
- `audit_log(id, actor agent|user, task_kind, integration, action_json, proposal_id, result, at)`
- `brain_profile(section, content, updated_at)`, `brain_notes(id, kind note|person|service|
  decision|investigation|exemplar|episodic, title, body, source_ref, embedding BLOB, updated_at)`
  + FTS5, `brain_digests(scope, content, source_version, updated_at)`
- `repos(id, path, default_branch, github_slug)` for code agents
- `settings(key, value)` incl. `cheap_model_account_id`, `embedding_account_id`

## Provider abstraction
```ts
interface ChatBackend {
  provider: 'anthropic'|'openai'; kind: 'api'|'cli';
  listModels(account): Promise<ModelInfo[]>;
  stream(req: TurnRequest, signal: AbortSignal): AsyncIterable<StreamEvent>;
}
// StreamEvent: text_delta | tool_use | tool_result | usage | session | rate_limited | done | error
```
- **api**: replay full history; cost = tokens × `models`; tools via native SDK tool-calling,
  executed in-process against `integrations/*/tools.ts` and connected MCP clients.
- **claude-cli**: `claude -p --output-format stream-json --verbose --include-partial-messages
  --model X --permission-mode dontAsk --strict-mcp-config --mcp-config <harness.json>
  --tools "" --allowedTools "mcp__harness__*"`, prompt on stdin, env
  `CLAUDE_CONFIG_DIR=<userData>/claude-accounts/<acct>`, `DISABLE_AUTOUPDATER=1`.
  Same account as last turn → `--resume <sid>`; else `--session-id <new>` + serialized history.
  `result` → `session_id`, `usage`, `total_cost_usd`; `system/api_retry error=rate_limit` →
  `cooldown_until`, trigger failover.
- **codex-cli**: `codex exec --json -m X --sandbox read-only -a never --skip-git-repo-check -`,
  env `CODEX_HOME=<userData>/codex-accounts/<acct>` with `[mcp_servers.harness]` in its
  config.toml; resume `codex exec resume <id>`; usage from `turn.completed`, cost estimated.
  Reports `unavailable` with install hint until `codex` resolves on PATH.
- **Account login**: "Log in" button spawns Terminal with the account's env running `claude` /
  `codex login`. Account picker shows login state per config dir.
- **accountPolicy**: ordered candidates (subscriptions by priority, then API keys); skip
  accounts in cooldown or over budget; record which account served each turn.

## Integrations
Each has `client`, `monitor { poll(): MonitorItem[] }`, `tools` (read), `writes` (WR, via
proposals). Polling on croner; dedupe on `(kind, external_id)`; `needs_attention` → notification.
- **Slack**: manifest app, user scopes `channels:history channels:read groups:history
  groups:read im:history im:read mpim:history mpim:read search:read users:read` (+`chat:write`
  for WR). `users.conversations` 10 min; `conversations.history/replies` 60–90 s round-robin;
  `search.messages <@me>` 2 min; token bucket 40/min. Attention = DM/mention where last reply
  isn't mine. Write: `chat.postMessage` in thread.
- **Gmail**: GCP project, consent Internal, Desktop OAuth client, PKCE loopback on
  `127.0.0.1:<random>`. Scope `gmail.readonly` (+`gmail.modify` for WR). `messages.list
  newer_than:7d` then `history.list` 60 s; 404 → full resync. `email_rule` evaluated first;
  model categorizes the rest with `--output-schema`/structured output. Write: add label.
- **OpsGenie**: read-only API integration key (+ write key for WR), `GenieKey` header. Poll
  60 s `status:open AND (owner:me OR responders:me)`; fetch alert/notes/logs on change; match
  `runbook`; run investigation with `LogSource` tools. Writes: ack, add note.
- **CloudWatch** (`LogSource`): `fromSSO({profile})` per configured env; tools
  `filter_log_events`, `start_query`/`get_query_results` (Logs Insights), `get_metric_data`.
  Surface expired-SSO as an inbox item with "run `aws sso login`".
- **New Relic** (`LogSource`): NerdGraph `POST https://api.newrelic.com/graphql`, header
  `API-Key`; tool `nrql(query)` scoped to configured account IDs.

## Agents
`trigger_json`: `{kind:'cron', expr, tz}` or `{kind:'event', source: alert|slack_mention|email,
filter}`. Runner builds prompt from persona + template + event payload, resolves account via
policy, streams into the agent's conversation, records `agent_runs`, raises notification if the
run output is flagged (model returns `needs_attention: true` via structured output). WR tool
calls from untrusted agents become `action_proposals`.

## Tray and notifications
`tray.ts`: template icon + attention count title; click toggles a frameless `BrowserWindow`
popover (renderer `popover/`) listing top inbox items with resolve/snooze/approve/open.
Native `Notification` on new attention items and 80% budget; click focuses the item.

## IPC
`invoke` requests; push channels `chat:event {turnId,event}` (deltas batched ~30 ms),
`inbox:changed`, `notifications:new`. Groups: `accounts`, `models`, `personas`,
`conversations`, `chat`, `usage`, `agents`, `integrations`, `inbox`, `proposals`, `mcpServers`,
`search`.

## Phases
**Build order (revised 2026-10-07): P1 → P1.5 → P1.6 → P2 → P2.5 → P5 → P3 → P6 → P4.** (P3 done 2026-10-14; P1.7, onboarding and reset, done 2026-10-16 before P6.)
P5 (on-call) moves ahead of P3 (brain): it depends only on what P2/P2.5 built, and the
brain is better designed after on-call and pipelines have produced real data. P5 includes a
"brain-lite" prerequisite (profile editor) so the investigation agent has basic context.
Phase numbers are kept stable because addenda and `APP_EVENT_KINDS` reference them;
P4 (Slack, Gmail, Calendar) is built last. Consequences:
- P3 voice seeding from sent Slack/Gmail messages moves into P4; P3 seeds the brain from
  notes, personas, and existing PR review/validation artifacts instead.
- P5's investigation agent writes findings to the inbox and brain only; posting to Slack
  becomes a P4 follow-up. The `slack.post` task kind stays seeded at `observe`.
- Morning brief and end-of-day report agents move from P4 to P3 (they need only the brain,
  PRs, and agents), covering PRs and alerts until Slack/email sources exist.

**P1 — chat core, multi-account, usage, tray shell**
Scaffold; schema+FTS5; accounts (API keys, N Claude config dirs, Codex home, login launcher);
4 backends; orchestrator + account policy with failover; personas; streaming chat with
per-turn account/model picker and provenance; usage view + budgets; tray icon + popover shell
(empty inbox); search.
Verify: one conversation, turns across two Claude Max accounts, Codex, Anthropic API, OpenAI
API, each coherent; force a cooldown on one account → next turn fails over automatically;
budget at 80% raises notification; `pgrep claude` empty after abort; tray count updates.

**P2 — inbox, agents, MCP, proposals**
Inbox as home + popover contents; agents (cron + event bus stub); MCP server with web fetch
tool; MCP client connecting an external server (an internal MCP server); tools in chat for
both backend kinds; proposals queue with approve/reject.
Verify: `* * * * *` agent → 3 runs/messages; banner focuses thread; an Atlassian or internal
MCP server tool call succeeds from chat on API and CLI backends; a WR proposal executes only
on approve.

**P3 — Brain**
Profile editor; notes with FTS5 + sqlite-vec; `brain.*` MCP tools; cached-prefix injection
for all four backends; digest and consolidation agents on the cheap tier; Slack/Gmail sent
backfill for voice exemplars; draft-vs-sent diff capture.
Verify: same question asked twice on an API account shows cache-read tokens on the second
call; an agent answering a service question cites a `brain_notes` row; nightly consolidation
reduces duplicate episodic notes; voice exemplars retrieved for a Slack draft.
Note for the P3 brief (2026-10-07, after Phase 5): investigations persist only as reports today;
nothing maintains a runbook. P3 should: key alert-type digests by incident fingerprint or matched
runbook; have the investigator read its digest instead of the raw "Previously" list; and offer a
"promote to runbook" proposal (new task kind, starts at Observe) when a finding recurs, adding a
known cause, the query that found it and the first action that worked. Runbooks stay concise:
short bullets, edits that merge into existing entries rather than append, no narrative. Verify:
a recurring alert's digest updates and a promote proposal yields a shorter runbook, not a longer log.

**P4 — Slack, Gmail, Calendar**
Monitors, rules, on-demand drafts, autonomy dial per task type, Slack post + Gmail label/send
writes via proposals; `slack_mention`/`email` events feed agents; Calendar read tools + prep
notes; morning brief and end-of-day report agents.
Verify: seeded DM appears with "draft" button; approve posts reply; email rule categorizes
deterministically, unmatched email categorized by model; brief lists yesterday's actions.

**P5 — On-call**
OpsGenie monitor + tools + ack/note writes; runbooks; CloudWatch and New Relic log sources;
`alert` event triggers an investigation agent that posts findings (proposal) to Slack.
Verify: test alert → investigation with CloudWatch and NRQL evidence within one poll; ack
proposal executes on approve; expired SSO surfaces as inbox item.

**P6 — Code work**
`repos` config; `code` agent kind running `claude`/`codex` with tools in a git worktree;
Jira via Atlassian MCP (pick ticket, comment, transition as proposals); GitHub via `gh`:
open PR, read review comments, push fixes, watch CI; review-others agent producing draft
review comments as proposals.
Verify: a small Jira ticket → branch + PR proposal with passing CI; a review comment on that
PR → follow-up commit proposal; a teammate PR → draft review in inbox.

## Risks → mitigation
- CLI stream schema drift → zod per line, unknown events skipped, version pin/feature-detect.
- Subscription limit mid-run → detect signals, cooldown, policy failover.
- Orphan subprocesses → registry; SIGTERM then SIGKILL on abort/quit.
- Native module rebuild → electron-vite externalize + postinstall rebuild + DB smoke test.
- Write safety → all writes through proposals; trusted flag per agent only.
- OpsGenie EOL → `OnCallProvider`. Gmail historyId expiry → tested resync. AWS SSO expiry →
  surfaced, never silent.

## Handoff notes for the implementing agent (refreshed 2026-09-28, after Phase 1.6)
- The app is named **Brian** (bundle id `app.brian.desktop`). "Brian" = the app; "the brain"
  = its knowledge store (`brain_notes`). Phases 1, 1.5, 1.6 and several follow-ups are
  implemented and committed. **README.md ["Deviations"](../decisions.md) and CHANGELOG.md are
  authoritative over this plan's data model and file layout wherever they differ.** Read both first.
- Working style: keep all messages concise. The owner prefers critique and suggestions
  over silent compliance; surface trade-offs briefly, then act.
- Before starting a phase: `git status` must be clean. If another agent left uncommitted
  work, stop and ask the owner rather than committing or discarding it.
- Environment: macOS, Node 24 via nvm (`.nvmrc`), npm 10, `gh` 2.94 authenticated. No Rust.
  `claude` CLI at `/opt/homebrew/bin/claude` (v2.1.212 at planning time); `codex` installed
  via `npm i -g @openai/codex` (0.158). Per-account isolation via `CLAUDE_CONFIG_DIR` /
  `CODEX_HOME`. Do NOT use `claude --bare` (skips subscription OAuth).
- Verification commands: `npm run typecheck`, `npm test` (vitest under Electron's Node),
  `npm run build && node scripts/smoke.mjs out-smoke` (`--live` for real cheap turns),
  `npm run dist` for DMGs. `test/portability.test.ts` must keep passing: nothing personal
  (names, logins, home paths, company names) in shipped files or tests.
- Anthropic API defaults: model IDs `claude-opus-5`, `claude-sonnet-5`, `claude-haiku-4-5`,
  `claude-fable-5-1`, `claude-opus-5-5`; `thinking: {type: "adaptive"}` (none for Haiku);
  streaming. Cheap tier default `claude-haiku-4-5`; embeddings OpenAI `text-embedding-3-small`.
