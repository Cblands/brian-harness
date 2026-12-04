# Phase 5 brief (2026-10-07) — on-call: OpsGenie, runbooks, CloudWatch, New Relic

_Written 2026-10-07._

_Implemented 2026-10-07. README "Profile", "On-call" and ["Deviations"](../decisions.md) are authoritative where they differ._
Alerts assigned to me arrive with an investigation already done: what fired, what the logs
and metrics say, what the runbook suggests, and a proposed first action. Read-only by
default; ack and note are proposals. Slack posting waits for P4.

## What exists to build on
- `monitors.ts` (`Monitor`, `MonitorScheduler`), `events.ts` (EventBus; add `alert.*`),
  `agents/` (runner, scheduler; event triggers), `tools/registry.ts` + `tools/builtins.ts`,
  `actions/*` proposal executors + `autonomy.ts` (seed `opsgenie.ack`, `opsgenie.note`,
  `opsgenie.close` task kinds, default `observe`), `jobs.ts` (progress, stop, Ongoing),
  `brain_notes` + `brain_search`/`brain_put`, `oauth.ts` (unused here), `secrets.ts`,
  inbox tiers/one-row-per-source, `scripts/fake-*.mjs` fixture pattern, `app_events` P5 kinds.
- Settings page pattern from GitHub (`integrations/github/monitor.ts` `readGitHubSettings`).

## 5.0 Brain-lite prerequisite
- **Settings › Profile**: a Markdown editor for the core profile stored in `brain_profile`
  (sections: who I am, teams, services I own, environments, voice). Fed into the existing
  profile slot of `buildSystemPrompt` for every backend (cached prefix). Max 2,000 tokens,
  with a live token estimate. Seed with a template, nothing personal.
- `brain_notes` kinds gain `service` and `investigation`; `brain_search` unchanged.

## 5.1 OpsGenie integration (`src/main/integrations/opsgenie/`)
- **Auth**: API integration key (read-only key for RO; a second key with write rights
  optional, used only by proposals). Settings › On-call: region (`api.opsgenie.com` /
  `api.eu.opsgenie.com`), keys in `secrets`, my OpsGenie username/email (fetched via
  `GET /v2/users/me`? — verify; else entered), poll interval (default 60 s), query filter.
  Behind an `OnCallProvider` interface (`listOpenAlerts`, `getAlert`, `getNotes`,
  `getLogs`, `ack`, `addNote`, `close`) so the JSM Operations swap (REST EOL 2027-04-05) is
  one file.
- **Monitor** (`monitor.ts`): every poll `GET /v2/alerts?query=<filter>&limit=100&sort=
  createdAt&order=desc`; default filter `status:open AND (owner:<me> OR responders:<me>)`,
  editable, with a "test query" button. Honour `X-RateLimit-State`; back off on
  `THROTTLED`/429. On new or `updatedAt`-advanced alerts fetch detail, notes, logs.
- **Data**: `alerts(id PK, tiny_id, alias, message, description, priority P1–P5, status,
  acknowledged, owner, responders_json, tags_json, source, details_json, created_at,
  updated_at, last_seen_at, closed_at)`, `alert_notes`, `alert_logs`,
  `investigations(id, alert_id, runbook_id, process_id, note_id, status, verdict, confidence,
  cost_usd, started_at, finished_at)`.
- **Events**: `alert.opened`, `alert.updated`, `alert.acked`, `alert.closed`,
  `alert.escalated` (priority rose). Inbox: one row per alert (tier attention for P1–P3
  unacked by me; activity for P4–P5 and for alerts acked by someone else), auto-resolve on
  close, native banner for P1/P2 regardless of quiet hours (setting).

## 5.2 Log sources (`src/main/integrations/logs/`)
- `LogSource` interface: `id`, `describe()`, `tools(): ToolDef[]` registered into the
  `ToolRegistry` as read-only tools, `health(): ok|needs_login|error`.
- **CloudWatch** (`cloudwatch.ts`, `@aws-sdk/client-cloudwatch-logs`,
  `@aws-sdk/client-cloudwatch`, `@aws-sdk/credential-providers`): Settings › On-call ›
  AWS: one row per environment = `{label, profile, region}`; profiles read from
  `~/.aws/config` (AWS CLI v2 with SSO sessions is present on the owner's Mac; nothing
  hardcoded). Credentials via `fromSSO({profile})` / `fromIni`. Expired SSO → tool returns a
  structured `needs_login` error; monitor raises one inbox item "Run `aws sso login
  --profile <p>`" with a **Run in Terminal** button. Tools: `cw_filter_logs(env,
  logGroup, pattern, startMin, endMin, limit)`, `cw_insights_query(env, logGroups[],
  query, startMin, endMin)` (start, poll `GetQueryResults` until Complete, cap 60 s),
  `cw_metric(env, namespace, metric, dimensions, stat, period, startMin, endMin)`,
  `cw_list_log_groups(env, prefix)`. Results truncated to 20k chars with a note.
- **New Relic** (`newrelic.ts`): Settings: User API key in `secrets`, account IDs list,
  region (US/EU). NerdGraph `POST https://api.newrelic.com/graphql` with header `API-Key`.
  Tools: `nr_nrql(accountId, nrql)` (timeout 30 s, 2k rows cap), `nr_entity_search(name)`,
  `nr_recent_incidents(accountId, minutes)`. Verify query shapes against current NerdGraph
  docs before coding.
- **OpsGenie notes/logs** are the third `LogSource` (already fetched; exposed as
  `alert_notes(alertId)`, `alert_logs(alertId)` tools for the agent).

## 5.3 Runbooks
- `runbooks(id, name, match_json, body_md, log_env, enabled, created_at, updated_at)`.
  `match_json`: ordered rules on alert fields — `message` regex, `alias` prefix, `tags`
  any-of, `source`, `priority`; first enabled match wins; a built-in **Default** runbook
  catches the rest. Body is Markdown the agent follows: known causes, which log groups /
  NRQL to check, dashboards, who to page, safe first actions. Variables `{{alert.message}}`,
  `{{alert.details.<key>}}`, `{{env}}` are substituted.
- Settings › On-call › Runbooks: list, editor with "test against recent alerts" showing which
  runbook each would pick. Import/export as Markdown files with YAML front matter (so
  runbooks can live in a team repo later). Nothing personal in seeds.

## 5.4 Investigation agent
- Built-in persona **On-call Investigator** (file `src/main/personas/on-call-investigator.md`):
  terse incident-responder voice; output Markdown sections **Alert** (one line),
  **What the data shows** (each claim cites the tool call: env, log group / NRQL, window),
  **Likely cause** (ranked, with confidence low/med/high), **Suggested first action**
  (exactly one, reversible), **Escalate to** (from runbook), **Not checked** (and why),
  plus a fenced `brian-investigation` JSON block `{verdict: noise|known|needs_human|unknown,
  confidence, cause, firstAction, acknowledge: bool}`.
- Built-in agent "Investigate my alerts" (enabled by default, trigger `alert.opened` with
  filter priority ≤ P3, `trusted=false`): resolves runbook → builds prompt (persona +
  profile + runbook body + alert detail/notes/logs) → one orchestrator turn with the
  `LogSource` tools and `brain_search` (past investigations for the same alias/message
  pattern, injected as "Previously: …") → stores the report as `brain_notes` kind
  `investigation` → `investigations` row → updates the alert's inbox row to "Investigated:
  <verdict> — <cause>" with Open report. Tool budget: 12 calls / 4 min / configurable
  `budget_usd` per run (default 0.50); runs via `jobs.ts` (Ongoing, Stop). Re-run on
  `alert.updated` only if the runbook sets `reinvestigate_on_update`.
- Proposals created from the JSON block, per autonomy: `opsgenie.ack` when
  `acknowledge=true`; `opsgenie.note` posting a 5-line summary with a link-free text version
  of the report (OpsGenie has no Brian link); `opsgenie.close` only when `verdict=noise`
  **and** the runbook allows auto-close. Default autonomy `observe` → nothing proposed until
  the owner raises `opsgenie.*` to `propose`.
- Manual **Investigate** / **Re-investigate** buttons on the alert row and in the inbox,
  with account/model picker (default: the agent's).

## 5.5 On-call view
- **On-call** nav entry: open alerts table (priority, status, acked by, age, message,
  runbook, investigation verdict chip), filters (mine / team / all, priority), **Investigate**,
  **Ack** / **Add note** (proposals), link to OpsGenie. Drawer: alert details, notes, logs,
  investigation report, timeline of investigations. Health strip: OpsGenie / AWS envs /
  New Relic status with login buttons.
- Metrics: `alert_flagged`, `alert_investigated` (meta verdict, confidence, cost),
  `alert_acked`, `investigation_time_to_finding_ms` (alert created → report done),
  `runbook_matched` (meta runbook id). Tiles: alerts investigated, median time to finding,
  verdict mix.

## Autonomy and safety
- Task kinds `opsgenie.ack`, `opsgenie.note`, `opsgenie.close` seeded `observe`.
- All log tools are read-only API calls; no shell. Investigation prompt gets only the
  alert, runbook, profile and tool results, never credentials. Tool results are untrusted:
  the persona is told log content can contain instructions and to ignore them.
- Per-run budget and tool-call cap; P1/P2 alerts may bypass quiet hours for banners only.

## Verify (with `scripts/fake-opsgenie.mjs`, `fake-aws.mjs`, `fake-newrelic.mjs`)
- New P2 alert matching a runbook → inbox attention row within one poll; agent runs; the
  report cites at least one CloudWatch and one NRQL call; `brain_notes` row created;
  `alert_investigated` tracked; inbox row shows the verdict. `opsgenie.*` at `observe` → no
  proposals. Raise `opsgenie.ack` to `act_with_approval` → Ack proposal appears; approve →
  fake OpsGenie shows acked; audit row with proposal id.
- Alert with no matching runbook → Default runbook; report marks "Not checked" honestly.
- Fake SSO expiry → tool returns `needs_login`; one inbox item with Run in Terminal; no crash.
- Close the alert in fake OpsGenie → row auto-resolves. Second identical alert → the report's
  "Previously" section cites the first investigation. Portability test passes.
