# Phase 2 brief (2026-09-28) — autonomy dial, proposals, agents, MCP, skills

_Written 2026-09-28._

Supersedes the five-line "P2" entry in [the original plan](01-original-plan.md#phases). Build in
this order; each step is shippable.
Decisions: **MCP client includes remote HTTP servers with OAuth**; **first event triggers
are the existing PR events**; Slack/alert events arrive with Phases 4–5.

## What already exists (build on it, don't duplicate)
- `src/main/jobs.ts` + `processes` table + **Processes** tab: background job queue (max 3
  concurrent, progress, logs, stop, retry). `JobKind` union in `src/shared/types.ts`.
- `audit_log` (has `proposal_id`), `src/main/monitors.ts` (`Monitor` + `MonitorScheduler`),
  `src/main/inbox.ts` (`InboxSource`, `NotificationsSource`), `brain_notes`, `app_events`
  with P2 kinds declared, personas (built-ins: Code Review Engineer, PR Comment Resolver).
- GitHub writes today: a single `github_write_enabled` switch + per-action confirm + audit.
  Flows: post Proposed review, Perform comment actions, merge, close, push conflict fix.

## 2.1 Autonomy dial
- `task_types(kind TEXT PK, autonomy TEXT CHECK IN ('observe','propose','act_with_approval',
  'act_and_report'), updated_at)`. Seed every write-capable task kind now known:
  `github.pr_review_post`, `github.comment_actions`, `github.merge`, `github.close`,
  `github.push`, plus placeholders `slack.post`, `gmail.label`, `gmail.send`,
  `opsgenie.ack`, `opsgenie.note`, `jira.comment`, `jira.transition`. Default `observe`.
- Migration: `github_write_enabled=1` → GitHub kinds `act_with_approval`; else `propose`.
  Remove the boolean; `readGitHubSettings().writeEnabled` becomes a derived helper
  (`autonomy(kind) >= act_with_approval`).
- **Settings › Autonomy**: table of task kinds grouped by integration, a 4-position control
  each, one-line explanation of each level, and an "everything to observe" panic button.
- Semantics enforced in one place (`src/main/autonomy.ts`): `observe` = no proposal is
  even created (the UI hides the action); `propose` = proposal created, cannot be executed
  from the app; `act_with_approval` = proposal executes on user approval; `act_and_report`
  = executes immediately, inbox item afterwards. Agents may not exceed the task kind's
  level; an agent's `trusted` flag only skips the approval *click* at `act_with_approval`.

## 2.2 Proposals
- `action_proposals(id, task_kind, integration, action_json, preview_md, source_kind
  chat|agent|pr_review|comment_review|conflict, source_id, agent_id, status
  proposed|approved|executing|executed|rejected|failed|expired, result_json, error_text,
  created_at, decided_at, executed_at, expires_at)`.
- `src/main/actions/proposals.ts`: `propose(kind, action, preview, source)` →
  applies 2.1 semantics → `approve/reject/execute`. Execution runs through `jobs.ts` with
  `queued: false`, records `audit_log` with `proposal_id`, tracks `proposal_*` events.
- Refactor the five GitHub flows to go through `propose()`; their existing confirm dialogs
  become the approval step. Behaviour at the old "write on + confirm" setting is unchanged.
- `ProposalsSource implements InboxSource`: proposed items show as inbox rows with
  Approve / Reject / Open; approved-and-executed items resolve themselves. Popover shows
  them too. `expires_at` default 7 days → `expired`.

## 2.3 Agents
- `agents(id, name, enabled, trigger_json, prompt, persona_id, provider_id, account_id,
  model_id, tools_json, skills_json, trusted, conversation_id, last_run_at, next_run_at,
  created_at)`, `agent_runs(id, agent_id, trigger_json, process_id, conversation_id,
  message_id, status, needs_attention, summary, error_text, started_at, finished_at)`.
- `trigger_json`: `{kind:'cron', expr, tz}` | `{kind:'event', event, filter}` |
  `{kind:'manual'}`. Events available now (emitted by the GitHub monitor onto a new
  in-process `EventBus` in `src/main/events.ts`): `pr.review_requested`, `pr.new_team_pr`,
  `pr.approved`, `pr.changes_requested`, `pr.new_comment`, `pr.ci_failed`,
  `pr.merge_conflict`, `pr.merged`, `pr.closed`. Filter: repo glob, author list, labels.
  Cron via croner (already a dependency); `MonitorScheduler` pattern, one Cron per agent.
- Runner (`src/main/agents/runner.ts`): a `JobKind` `agent_run`; builds the prompt from
  persona + agent prompt + event payload (rendered as Markdown) + brain profile slot; runs
  one orchestrator turn on the agent's account/model with its tools and skills; appends
  to the agent's own conversation (created on first run, titled after the agent);
  structured tail `{"needs_attention": bool, "summary": str}` parsed from a fenced
  `brian-agent` block (same technique as `brian-review`); raises an inbox item when
  `needs_attention`; any write tool call becomes a proposal per 2.1/2.2. Concurrency and
  stop via `jobs.ts`. Budget/cooldown/failover identical to chat.
- **Agents** nav entry: list with enabled toggle, trigger summary, last/next run, Run now;
  editor for all fields; run history linking to the conversation and the process log.
- Seed two disabled example agents: "Review PRs requested of me" (event
  `pr.review_requested` → runs the existing PR review job) and "Morning PR digest"
  (cron 08:30 weekdays → summarise open PRs needing me; `needs_attention` if any).

## 2.4 Tool registry and Brian's MCP server
- `src/main/tools/registry.ts`: one `ToolDef { name, description, inputSchema (zod),
  readOnly: boolean, taskKind?: string, run(input, ctx) }`. Tools are executed
  **in-process** for API backends (native SDK tool-calling on both families) and exposed
  to CLI backends through a stdio MCP server `src/main/mcp/server.ts` (built as a separate
  entry in `electron.vite.config.ts`, spawned with `ELECTRON_RUN_AS_NODE=1` and the
  userData path + a one-time auth token in env; never argv). Passed to `claude` via
  `--mcp-config <tmp json> --strict-mcp-config --allowedTools "mcp__brian__*"` and to
  `codex` via `[mcp_servers.brian]` in the account's `CODEX_HOME/config.toml`.
- Built-in tools (P2): `web_fetch(url)` (readability-extracted text, 50k char cap,
  http/https only, no private IPs), `brain_search(query)`, `brain_get(id)`,
  `brain_put(kind, title, body)` (taskKind `brain.write`, default `act_and_report` — local
  only), `prs_list(filter)`, `pr_get(id)`, `pr_diff(id)`, `pr_comments(id)`,
  `metrics_summary(range)`. Write tools with a `taskKind` route through `propose()`.
- Tool calls tracked as `mcp_tool_call` with tool name and source (chat|agent).

## 2.5 MCP client (external servers, incl. OAuth)
- `mcp_servers(id, name, transport stdio|http, command, args_json, env_json, url,
  enabled, auth_json /* oauth metadata: issuer, client_id, registration */, status,
  last_error, tools_json /* cached listing */, created_at)`. Secrets (tokens, env values
  marked secret) in `secrets` via safeStorage, keyed `mcp:<id>:<name>`.
- `src/main/mcp/client.ts` using `@modelcontextprotocol/sdk` `Client` with
  `StdioClientTransport` and `StreamableHTTPClientTransport`. **OAuth**: implement the
  SDK's `OAuthClientProvider` interface: discover metadata (`/.well-known/oauth-protected-
  resource` → authorization server metadata), dynamic client registration when offered,
  PKCE, loopback redirect on `127.0.0.1:<random>` via a one-shot `http.createServer`
  opened with `shell.openExternal`, refresh tokens stored encrypted; re-auth banner on
  401. Same loopback helper the Gmail flow (P4) will reuse: put it in `src/main/oauth.ts`.
- **Settings › MCP servers**: add (stdio: command/args/env; http: URL), Connect / Log in,
  status, tool list with per-tool enable, Remove. Import from a Claude Code style
  `mcpServers` JSON blob to make adding Atlassian or an internal MCP server a paste.
- External tools join the registry namespaced `<server>__<tool>` and are treated as
  **read-only unless the user marks a tool as write** in the tool list, in which case it
  gets a `taskKind` `mcp.<server>.<tool>` (default `observe`) and routes through proposals.
  For CLI backends, external servers are **bridged through Brian's stdio server** (Brian
  holds the tokens), so one `--mcp-config` covers everything on every backend.

## 2.6 Chat integration
- Composer gets a **Tools** chip (registry tools grouped by source, remembered per
  conversation) and the **Skills** chip from the [Skills addendum](06-skills.md). API backends: SDK tool
  loop with per-tool timeout 60 s, max 25 tool calls per turn, results streamed into the
  transcript as collapsible blocks. CLI backends: `--allowedTools` limited to the selected
  tools. Model switches mid-conversation keep tool results as text in the replayed history.
- Failover to an account kind that can't run a selected tool/skill drops it and says so
  in the turn's `meta_json` and a small notice in the UI.

## 2.7 Skills
- Implement the ["Skills (added to Phase 2)" addendum](06-skills.md) after 2.6, as written.

## 2.8 Inbox as home
- Already the landing view. Add `ProposalsSource` and `AgentRunsSource` (runs with
  `needs_attention`), a source filter, and Approve/Reject/Open actions in the popover.

## 2.9 Model catalog upkeep (owner should not have to think about it)
- **Scheduled refresh**: `MonitorScheduler` job `models` (default weekly, setting
  `models_refresh_days`) calls `models:refresh` for one enabled API-key account per
  provider family. New models are inserted `enabled=0` so pickers stay clean, and one
  inbox item per run lists them: "3 new models from OpenAI — review prices" linking to
  Settings › Models with the new rows filtered and highlighted. Models that vanish from
  the provider list are marked `deprecated_at` (not deleted; history intact; hidden from
  pickers after 30 days).
- **Bundled price table**: `src/main/db/prices.json` ships with each release, keyed by
  provider family + model id, with a `source_url` and `as_of` date per row. On startup,
  rows whose price `source='seed'` (never edited by the user) are updated from the bundle;
  user-edited rows are never overwritten, but a "bundle differs" hint appears next to them.
  Newly refreshed models get bundled prices automatically when present; only truly unknown
  models arrive unpriced. Keep `prices.json` current as a release checklist item.
- Settings › Models shows per row: price source (`bundle <as_of>` / `you` / unpriced) and
  a one-click "use bundle price". Metrics: `models_refreshed` (meta: added, deprecated).
- Verify: point a fake provider at `scripts/fake-openai.mjs` returning one new model →
  weekly job inserts it disabled, raises one inbox item, price filled from a test bundle;
  a user-edited price survives a bundle change and shows the hint.

## Verify (end of phase)
- Autonomy: set `github.pr_review_post` to `observe` → Post button hidden; `propose` →
  proposal appears, cannot execute; `act_with_approval` → Approve posts, audit row has
  `proposal_id`; `act_and_report` → posts immediately, inbox item afterwards. Existing
  smoke checks for GitHub writes still pass.
- Agents: `* * * * *` cron agent → 3 runs, 3 messages in its conversation, 3 `agent_run`
  events, Processes shows and can stop one; event agent fires on a seeded
  `pr.review_requested` from `scripts/fake-gh.mjs`; an agent calling a write tool at
  `propose` yields a proposal, not an action.
- MCP server: on a claude-cli account, ask "search my brain for X" → `brain_search` call
  visible in the transcript; same on an API account. Codex account: same via config.toml.
- MCP client: add an internal MCP server (stdio) and one OAuth HTTP server; Log in completes in
  the browser, tools listed, a tool call succeeds from chat on API and CLI backends;
  revoke the token server-side → re-auth banner, no crash.
- Skills: per the [Skills addendum](06-skills.md). Portability test passes; `npm run dist` still builds.
