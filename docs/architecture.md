# Architecture

This page describes how Brian is put together, for someone about to read or change the code. It
covers what runs in which process, where each feature lives, how data is stored, and the rules the
code relies on. For what the features do from a user's point of view, read the guide in
[guide/](guide/); for why things were built this way, read [decisions.md](decisions.md), whose
"Terms" section defines the words used here (account, task kind, proposal, the brain and so on).
How to run the checks is in [testing.md](testing.md).

Brian is an Electron app written in TypeScript: Electron 44, built with electron-vite, with a React
19 renderer and a SQLite database opened through better-sqlite3. It runs on macOS only. All state
is local, in one data folder.

## Processes and bundles

electron-vite builds three bundles from one configuration (`electron.vite.config.ts`).

| Bundle | Source | Output | What runs there |
| --- | --- | --- | --- |
| Main | `src/main/index.ts` | `out/main/index.js` | Everything with side effects: the database, secrets, model calls, subprocesses, polling, the tray, IPC handlers. |
| Preload | `src/preload/index.ts` | `out/preload/index.js` | Exposes one object, `window.harness`, with `invoke` and `on`. |
| Renderer | `src/renderer/` | `out/renderer/` | The React user interface. Sandboxed, context-isolated, with no Node access. |

```
renderer  -- window.harness.invoke(channel, payload) -->  preload  -->  main (ipcMain.handle)
renderer  <-- push channels (webContents.send) ------------------------  main

main  -- spawns -->  claude / codex
main  <-- MCP over HTTP on 127.0.0.1, one bearer token per turn ----  claude / codex
main  -- runs -->  gh, git, aws (short-lived commands)
```

Only the renderer bundle is minified (about 0.6 MB instead of 1.3 MB): every window parses it
when it opens. The main and preload bundles are left readable, because they load once and their
stack traces are what a bug report quotes.

The main window and the menu-bar popover load the same renderer bundle; the popover is the same
page opened with `#popover` in its URL. Closing the main window hides it, and the app keeps running
in the menu bar.

**Startup.** The time from launch to a painted window is spent on the main process's thread, so
two things are kept off it. The main window is made right after `wireCore` (which opens the
database and sets the theme), before the other services are built: its process starts while they
are. The page cannot run ahead of them, because the function that builds them does not yield and
the same thread serves the page's files and answers its IPC calls. And the large SDKs (`openai`,
`@anthropic-ai/sdk`, the MCP SDK, the AWS SDK, `linkedom`) are loaded by the first call that needs
one, with `await import(...)` where they are used; a static import of one would be evaluated
before the window exists. `test/startup.test.ts` fails on such an import (`import type` is free).
`e2e/perf/startup.mjs` measures the result.

The renderer never touches the database, the network or the file system. Anything it needs goes
through an IPC channel, and anything that must be recorded (usage, activity events, audit rows) is
written by the main process at the point where the action completes.

## Source layout

Code is grouped by feature. The path alias `@shared` points at `src/shared` in all bundles.

| Path | What is in it |
| --- | --- |
| `src/main/index.ts` | The entry: sets the data folder, takes the single-instance lock, applies a pending reset, then hands over to the wiring in `app/`. |
| `src/main/app/` | Startup wiring (constructing services and connecting them), windows, the tray and its popover. |
| `src/main/platform/` | Process spawning and the process registry, the push bus, the login shell's `PATH`, git and Terminal helpers, the monitor scheduler, command-line tool detection. |
| `src/main/db/` | `db.ts` (open, migrate, seed), `seed.ts`, `migrations/`, and `repos/` (all SQL). |
| `src/main/ipc/` | Channel registration and the handlers, one module per area. |
| `src/main/providers/` | Accounts, the secrets store, the model catalogue and the shipped price table. |
| `src/main/backends/` | The model backends: two API backends and two CLI backends. |
| `src/main/chat/` | The orchestrator, account policy, transcripts, the system prompt, context trimming. |
| `src/main/usage/` | Usage sync: subscription limits and provider-reported spend. |
| `src/main/inbox/` | The inbox and its sources, notifications and banners. |
| `src/main/autonomy/` | The autonomy dial and the proposals queue. |
| `src/main/jobs/` | The job queue behind the Processes tab. |
| `src/main/agents/` | The event bus, the agent scheduler and the agent runner. |
| `src/main/tools/` | The tool registry, Brian's built-in tools, `web_fetch`. |
| `src/main/mcp/` | Brian's MCP server, the bridge it talks to, the client for external servers, OAuth. |
| `src/main/skills/` | Custom skills and their sync to each account kind. |
| `src/main/github/` | The `gh` client, the PR monitor, reviews, comment reviews, review follow-up, conflict resolution, PR writes. |
| `src/main/code/` | Worktree agents, agent permission rules, the sandbox for repository commands, repository discovery, and the steps fixes and issue work share: one change to one repository (`prepareChange.ts`) and the push with its draft pull request (`openPr.ts`). |
| `src/main/pipeline/` | The PR pipeline engine, its prompts and parsers, model choice, repository tools. |
| `src/main/issues/` | Code work from a GitHub issue: the planner's and the coding agent's prompts, and the worker that plans, implements and proposes the pull request. |
| `src/main/oncall/` | The alert monitor, investigations, fixes, runbooks, automatic acknowledgement; `providers/` for OpsGenie, JSM and Rootly; `logs/` for the AWS CLI, CloudWatch, New Relic and alert logs. |
| `src/main/discussions/` | "Discuss" chats with the agent behind a review, investigation or plan. |
| `src/main/brain/` | Embeddings, hybrid search, digests, episodic notes, consolidation, briefs. |
| `src/main/metrics/` | The activity log (`track`) and the queries behind the Metrics view. |
| `src/main/setup/` | Onboarding, full reset, lighter clears, settings export and import. |
| `src/main/personas/` | The built-in personas as Markdown, imported as text at build time. |
| `src/main/lib/` | Small shared helpers, such as the fenced-JSON parser. |
| `src/preload/` | The bridge and its type declaration. |
| `src/renderer/src/` | `views/`, `components/`, `stores/`, `hooks/`, the popover, and the `api` wrapper. |
| `src/shared/` | Types (`types/`), the IPC contract (`ipc/`), and one module per feature for logic both sides need. |
| `test/` | Unit tests (vitest), with `helpers/` and `fixtures/`. |
| `e2e/` | The end-to-end smoke suite and the fake servers in `fakes/`. |
| `scripts/` | `build-icon.mjs` and `bump-version.mjs`. |

Four of the largest pieces are folders with one file per area and an `index.ts` that composes
them: `src/main/db/repos/`, `src/main/ipc/handlers/`, `src/shared/ipc/` and
`src/shared/types/`. Import them by the folder path (`@shared/ipc`, `@shared/types`,
`../db/repos/index`). The larger renderer views are folders too (`views/settings/`, `views/prs/`,
`views/onboarding/steps/`).

### The data folder

Everything Brian stores is under `~/Library/Application Support/Brian/`, for development runs and
packaged builds alike. `BRIAN_USER_DATA` points the app at another folder, which is how the smoke
suite and experiments stay away from real data.

| Path under the data folder | Contents |
| --- | --- |
| `harness.db` | The SQLite database (plus its `-wal` and `-shm` files). |
| `claude-accounts/<account id>/`, `codex-accounts/<account id>/` | One configuration folder per subscription account, used as `CLAUDE_CONFIG_DIR` or `CODEX_HOME`. |
| `cli-work/` | An empty, stable working folder for chat turns on the command-line tools. |
| `mcp-tokens/` | One file per running turn that names Brian's MCP endpoint and the turn's token, removed when the turn ends and wiped at startup. |
| `attachments/` | Files a model produced, per conversation. |
| `repos/` | Brian's own clones of repositories, when the user has not mapped a checkout. |
| `worktrees/` | Throwaway git worktrees for reviews, fixes, conflict resolution and discussions. |

## Database

Brian keeps everything in one SQLite file, opened in the main process through better-sqlite3. The
API is synchronous, which keeps repository code simple; the database runs in WAL mode with foreign
keys on.

**Migrations.** `src/main/db/db.ts` imports the numbered SQL files in `src/main/db/migrations/` as
text and lists them in the `MIGRATIONS` array. `migrate()` reads `PRAGMA user_version`, runs every
migration after that position inside its own transaction, checks `PRAGMA foreign_key_check`, and
sets `user_version` to the migration's position. There are 45 migrations. The rules:

- A migration file is never edited after it has shipped, because a database that has already
  applied it would not see the change. Files 001 to 042 are kept exactly as first written and are
  pinned by hash. A schema change is always a new file, appended to `MIGRATIONS`.
- A migration is identified by its position in the array, not by its file name, so never reorder
  or remove an entry.
- Foreign keys are off while migrating, because SQLite table rebuilds need that. Each migration
  must still leave no broken references.
- Do not add `CHECK` constraints for lists that will grow (statuses, agent actions, proposal
  sources). SQLite cannot alter a `CHECK`, so each new value would need a table rebuild. Validate
  in code with zod instead.
- When you add a migration, update the expected `user_version` in `test/db.test.ts`.

After migrating, `seed()` runs on every launch and inserts what is missing: built-in models and
the shipped price table, default settings, the task kinds (all at Observe), built-in personas, the
default pipeline, the Default runbook and the profile template. Rows the user edited are kept.

**Repositories.** All SQL lives in `src/main/db/repos/`, one file per feature. `createRepos(db)`
composes them into a single `Repos` object that services receive. Services take a `Pick<Repos, ...>`
of what they use, which is what lets tests pass a real in-memory database or a small stub. Rows are
mapped to the camelCase types in `src/shared/types/` at the repository boundary.

A list a view loads must not run a query per row. Read each kind of data the rows carry with one
query for all of them (`summaryByOpenPr`, `latestByAlert` and the like, which return a map by id),
as `listPrItems` (`src/main/github/prList.ts`) and `OnCall.list` do; `test/listQueries.test.ts`
holds both to a fixed number of statements. A loop of writes with no `await` in it goes in
`repos.transaction(...)`, so that it commits once.

Repositories prepare a statement where they use it (`db.prepare(sql).get(id)`). `openDatabase`
makes that cheap: it compiles each statement text once and hands back the same statement after
that. Because a statement is shared by every caller of its text, do not call `pluck`, `raw`,
`expand` or `safeIntegers` on one, and do not use `iterate`; `test/preparedStatements.test.ts`
checks this. Keep values out of statement text, so that the set of texts stays small.

**Ids and times.** Primary keys are ULIDs (sortable by creation time), generated in the repository.
Where an outside system already names the thing, that name is the key: a pull request's id is
`owner/repo#number`. Times are integer milliseconds since the epoch.

**Search.** Two FTS5 tables give full-text search: `messages_fts` over chat messages and
`brain_notes_fts` over brain notes. User input is turned into a safe query by `toFtsQuery`, so
punctuation never causes a syntax error. Vector search uses the sqlite-vec extension, loaded at
startup from its platform package. The vector tables (`brain_vec_<dimension>`) are created at
runtime once the extension has loaded, not by a migration, so the schema works on a machine where
the extension cannot load; `brain_embeddings` records which note chunks have vectors.

**Tables by feature.**

| Feature | Tables |
| --- | --- |
| Providers and accounts | `providers`, `accounts`, `secrets`, `admin_secrets`, `models`, `model_tombstones`, `personas`, `settings` |
| Chat | `conversations`, `messages`, `messages_fts` |
| Usage and metrics | `usage_events`, `rate_limit_windows`, `usage_sync`, `app_events` |
| Inbox | `notifications`, `mutes` |
| Autonomy | `task_types`, `action_proposals`, `audit_log` |
| Jobs | `processes`, `process_logs` |
| Agents | `agents`, `agent_runs` |
| MCP and skills | `mcp_servers`, `mcp_secrets`, `skills`, `skill_syncs` |
| Pull requests | `prs`, `pr_reviews`, `pr_comment_reviews`, `conflict_resolutions`, `review_threads`, `review_watches` |
| Repositories and pipelines | `repos`, `pipelines`, `pipeline_runs`, `pipeline_stage_runs` |
| On-call | `alerts`, `alert_notes`, `alert_logs`, `incidents`, `investigations`, `runbooks`, `alert_fixes` |
| Discussions | `discussions` |
| Brain | `brain_profile`, `brain_notes`, `brain_notes_fts`, `brain_embeddings`, `brain_digests`, `brain_profile_suggestions` |

**Retention.** Three kinds of rows are written for everything Brian does: activity events
(`app_events`), usage records (`usage_events`) and the records of agent and pipeline runs.
`Retention` (`src/main/retention/retention.ts`) deletes them once they are older than the
`history_days` setting (365 unless changed; 0 keeps everything), two minutes after startup and
daily after that; the SQL is in `src/main/db/repos/retention.ts`. It leaves alone a run that is
still going, a run the Inbox still lists, and the onboarding events. Nothing else is deleted by
age: chats, notes, pull requests, alerts, proposals and the audit log stay until the user clears
them, and child-process records are trimmed by count (`processes.prune`). The file does not
shrink (there is no `VACUUM`); freed pages are used again, so it stops growing. A table that gets
a row per turn, poll or run needs a line in the retention repository or a reason here.

`settings` is a key-value table; feature settings (GitHub, on-call, brain, quiet hours) are plain
keys in it. `models` is keyed by provider and id, because model ids collide across providers. Its
`source` column records where a row came from and `price_source` where its price came from, kept
apart so that enabling or renaming a model does not freeze its price.

## The IPC contract

The renderer talks to the main process through one typed contract in `src/shared/ipc/`, shared by
all three bundles. It has three parts:

- `requestSchemas`: a zod schema for the payload of every invoke channel. Channel names are
  `area:action`, for example `accounts:create` or `proposals:approve`.
- `InvokeResponses`: the response type of each channel.
- `PushPayloads`: the payload type of each channel the main process pushes to the renderer, such
  as `chat:event`, `inbox:changed` and `jobs:changed`.

`registerIpc` (`src/main/ipc/register.ts`) registers one `ipcMain.handle` per channel and works
out who is calling: the top frame of the main window or of the popover, showing the app's own
page (`sender.ts`), or nobody. `dispatch` (`src/main/ipc/dispatch.ts`, free of Electron so it is
unit-tested) then does the rest in order: it refuses a caller that is nobody, refuses a popover
call outside `POPOVER_CHANNELS`, parses the payload with the channel's schema, asks the user when
the channel has an entry in `ipcConfirmations` (both in `policy.ts`), calls the handler, and
returns `{ ok: true, value }` or `{ ok: false, error }`. Errors travel as values because Electron
would otherwise wrap them in an opaque rejection; the preload bridge unwraps the envelope and
throws a plain `Error` in the renderer.

**Confirmations.** A question is a `Confirmation` (`src/main/platform/confirm.ts`) and is asked
by one function, built in `src/main/app/confirm.ts` on a native dialog and passed to both
`dispatch` and the proposals service. A no comes back as the error text `Cancelled`
(`src/shared/confirm.ts`), which the renderer's `showError` ignores. A channel that lets the page
start a program, redirect a stored credential, raise autonomy or erase data needs an entry in
`ipcConfirmations`; the entry builds its text from the validated request and stored state.

**Each window's channel list.** A window is created with one extra process argument naming the
channels it may call (`src/shared/ipc/allowlist.ts`): every channel for the main window,
`POPOVER_CHANNELS` for the popover. The preload script refuses anything else before it leaves
the window, and `dispatch` applies the same list again. A channel the popover's screen starts
using must be added to `POPOVER_CHANNELS`.

The preload script exposes `window.harness` with two methods: `invoke(channel, payload)` and
`on(channel, listener)`, which returns an unsubscribe function. The renderer imports it as `api`
from `src/renderer/src/api.ts`.

Push messages go through `PushBus` (`src/main/platform/push.ts`), which sends to every open
window. Most push channels carry no payload and mean "this area changed, fetch it again". Chat
streaming is the exception: text deltas for a turn are merged and flushed about every 30 ms, and
control events (a new attempt, a failover, the final message) are flushed at once and in order.

A window Brian has hidden is not sent its pushes: the main window after it is closed (closing
hides it) and the tray popover after it loses focus. Each push would make the hidden page load
data and render it for nobody. `PushBus` keeps the last payload of each channel the window missed
and sends those when the window is shown again, so the page catches up with one load per channel.
This is why a push must be either "load it again" or the whole new value: a channel whose every
message matters has to be listed in `NEVER_HELD` in `push.ts`, as `chat:event` and `app:navigate`
are. Hide a window with the function `pauseWhileHidden` returns (`src/main/app/window.ts`), not
with `win.hide()`. Only Brian's own hide counts; a window that is covered by another, or behind a
sleeping display, is still sent everything. In the page, a timer that only keeps what is on
screen fresh uses `useVisibleInterval` (`src/renderer/src/hooks/`), which stops while the page is
hidden.

**To add an invoke channel:** add its schema to `requestSchemas` and its response type to
`InvokeResponses` in the area's file under `src/shared/ipc/`, then add the handler in the matching
file under `src/main/ipc/handlers/`. The `Handlers` type is mapped over every channel, so a missing
handler is a compile error. **To add a push channel:** add it to `PushPayloads` and to the channel
record in `src/preload/index.ts`. That record is typed as `Record<PushChannel, true>` so that
forgetting it is also a compile error; before that check existed, a missing entry made the
renderer throw at startup and show a blank window.

## Model backends

A backend turns one turn request into a stream of events. The interface is `ChatBackend` in
`src/main/backends/types.ts`: `availability`, `loginState`, `listModels`, optional `countTokens` and
`planUsage`, and `stream(request, signal)`. `stream` must never throw and must end with exactly one
terminal event (`done`, `error` or `rate_limited`). The other events are `text_delta`,
`thinking_delta`, `tool_use`, `tool_result`, `file`, `usage`, `session` and `rate_limit_window`.

`BackendRegistry` picks the backend from the provider's family and the account's kind:

| Backend | Used for | How it calls the model |
| --- | --- | --- |
| `anthropic-api` | API-key accounts on Anthropic-family providers | The Anthropic SDK, Messages API, with prompt caching. |
| `openai-api` | API-key accounts on OpenAI-family providers | The OpenAI SDK: the Responses API for the built-in OpenAI provider, Chat Completions for custom providers. |
| `claude-cli` | Claude subscription accounts | Runs `claude -p` with JSON streaming output. |
| `codex-cli` | ChatGPT subscription accounts | Runs `codex exec --json`. |

Providers are rows, not code: a custom provider has a family and a base URL, and its API-key
accounts use the family's API backend. Vendor-specific request options are sent only to the
vendor's own endpoint.

**CLI backends.** `runNdjson` (`src/main/backends/cliRunner.ts`) spawns the tool through the
`ProcessRegistry`, writes the prompt to standard input, and parses standard output line by line.
Every line is validated with zod and an unknown shape is skipped, because the tools' output formats
change between versions. Things to know:

- Each subscription account has its own configuration folder under the data folder, passed as
  `CLAUDE_CONFIG_DIR` or `CODEX_HOME`, so several logins coexist. An account can instead use the
  tool's default login (`configDir: null`).
- `cliBaseEnv` strips `ANTHROPIC_*`, `OPENAI_*`, `CLAUDE_CODE_*` and `ELECTRON_*` variables from
  the child's environment, so a stray API key cannot silently move a subscription onto API
  billing.
- An app started from Finder has a minimal `PATH`, so `resolveShellPath` asks the login shell for
  its `PATH` once. Use it (and `which`) whenever you look for a command-line tool.
- Chat turns on Claude Code replace its system prompt, run in the empty `cli-work` folder and load
  project settings only, so the user's own hooks and plugins do not run. Agent runs keep Claude
  Code's prompt and append the persona.
- Claude Code's `--allowedTools` splits on spaces, and the data folder's path contains one
  ("Application Support"). Permission rules that name a path therefore go in the `--settings`
  JSON. A bare `Read`, `Edit` or `Write` rule allows every path on the machine, so
  `src/main/code/agentPermissions.ts` rewrites them into one rule per working folder and denies
  credential folders outright. Every agent run also sets `blockReadsOutsideWorkingDirectories`,
  because a bare `Glob` or `Grep` rule would otherwise reach any path, and
  `blockWritesOutsideWorkingDirectories`, because the user's own settings load too and may hold a
  bare `Edit`. An agent run never lists `Bash`: `claudeAgentArgs` throws if one does. What an
  agent needs from git or from the repository's commands it gets from Brian's tools over the MCP
  bridge (`wireAgentTools` in `src/main/app/mcp.ts` binds a session to the run's checkout).
  `--add-dir` is variadic and would swallow a following prompt, so it is passed as
  `--add-dir=<dir>`.
- Codex runs with `--ignore-user-config`. Because that flag also skips its configuration file,
  Brian's MCP server is passed as `-c` overrides, and MCP calls are pre-approved
  (`default_tools_approval_mode="approve"`); without that, `codex exec` refuses every MCP call.
  Codex has no per-tool rules, so `src/main/backends/codexSandbox.ts` passes a permission profile
  instead: its commands read the run's own folders and write only a coding agent's worktree. Chat
  turns have no command tool.

**The orchestrator.** `Orchestrator.send` (`src/main/chat/orchestrator.ts`) is the one way to run a
model turn that belongs to a conversation; reviews, agents, investigations and pipeline stages use
it too. It stores the user message and an assistant placeholder, returns at once, and runs the
turn in the background. For each turn it:

1. Resolves the provider and model, then asks `orderCandidates` (`chat/accountPolicy.ts`) for the
   accounts to try: the picked account first if eligible, then subscriptions by headroom, then API
   keys. Accounts that are disabled, cooling down, over budget, near a subscription limit or
   missing credentials are skipped with a recorded reason. Failover stays within one provider so
   the chosen model stays valid.
2. Builds the request. The system prompt is assembled in a fixed order (base, profile, persona) so
   it stays byte-identical between turns. A CLI account resumes its session when it also served
   the previous turn; otherwise the history is replayed as text, trimmed to the model's context
   window.
3. Streams one attempt. A `rate_limited` result puts the account in cooldown and moves to the next
   candidate; `auth` and `unavailable` errors raise an inbox item and also move on. Other errors
   and a user abort end the turn.
4. Records usage and cost on the account that served the turn, checks its budget, and stores the
   final message with the list of attempts.

Work that calls a backend directly, such as an agent in a worktree, reports its usage through
`recordAgentUsage` so budgets and the Usage view stay complete.

**Tool loops.** API backends run tools themselves: the model asks for a tool, the backend calls
`request.runTool`, appends the result and continues, up to `MAX_TOOL_CALLS` (25) per turn. CLI
backends do not loop in Brian; the tool runs its own loop and reaches Brian's tools through the
MCP bridge described below. Either way the same registry executes the call.

## How a write happens

A write is any change to a system outside Brian: posting a review, pushing a commit, merging,
acknowledging an alert. Every write goes through one path, and nothing else in the code may call a
write method directly. The user-facing description is in [guide/autonomy.md](guide/autonomy.md) and
the security properties in [security.md](security.md).

1. **Task kind.** Each kind of write has a name, listed in `TASK_KINDS` in
   `src/shared/autonomy.ts` (for example `github.merge`). External MCP tools marked as writes add
   kinds named `mcp.<server>.<tool>` at runtime. A kind's level is a row in `task_types`; an
   unknown kind counts as Observe, so nothing unlisted can ever write.
2. **The dial.** `Autonomy.decide` (`src/main/autonomy/autonomy.ts`) is the only place levels are
   interpreted. It returns `blocked` (Observe), `propose_only` (Propose), `await_approval` or
   `execute`. A `cap` from an agent or pipeline stage can lower the level for one proposal and
   never raise it. An agent's `trusted` flag only skips the approval click at Act with approval.
3. **Proposal.** `Proposals.propose` (`src/main/autonomy/proposals.ts`) validates the action
   against the executor's schema, asks the dial, and stores a row in `action_proposals` with a
   title and a Markdown preview. At Observe it throws and stores nothing. Proposals expire after
   seven days.
4. **Executor.** Each task kind has one `Executor`, registered at startup by its feature
   (`registerGitHubExecutors`, `registerOnCallExecutors`, the fixer, and the tool registry for
   write tools). Its `run` is only ever called by `Proposals`, and receives an `ExecCtx` with the
   proposal id, the actor (`user` or `agent`) and a job handle. Execution is a job in the Processes
   tab, started outside the concurrency limit because writes are quick.
5. **Audit.** The executor writes a row to `audit_log` with the task kind, the action, the result
   and the proposal id. The lighter clears in Settings write audit rows too.

A button in the user interface follows the same path: the click and its confirm dialog arrive as
`confirmed: true`, which counts as the approval at Act with approval. Proposals have an `onDecided`
hook (executed, failed, rejected or expired), which is how a pipeline run resumes after its push
or merge is decided, and how issue work gives up a commit whose pull request was turned down. A
proposal that was mid-execution when the app quit is marked failed at the next launch with a note
to check the target, because the write may or may not have happened.

Commits that Brian makes (conflict resolutions, fixes and issue work) are local until a
`github.push` or `github.open_pr` proposal runs. They use the user's git identity, skip hooks and
never force-push. Two features open pull requests, and a task kind has one executor: each
registers an origin with `registerOpenPrOrigin` (`src/main/code/openPr.ts`), and the executor
sends an action to the feature whose record it names (`fixId` or `workId`).

## Tools and MCP

**The registry.** `ToolRegistry` (`src/main/tools/registry.ts`) holds every tool a model can call:
Brian's built-ins (`web_fetch`, `brain_search`, `brain_get`, `brain_put`, `prs_list`, `pr_get`,
`pr_diff`, `pr_comments`, `metrics_summary`), the repository tools used by pipelines and
discussions, the log-source tools used by investigations (`aws_cli`, `cw_*`, `nr_*`, `alert_*`),
and tools from external MCP servers. A tool is a `ToolDef`: a name, a zod input schema, `readOnly`,
and `run`. A tool with a `taskKind` is a write: `call()` never runs it directly but turns the call
into a proposal, and the model is told the action is waiting for the user.

`call()` never throws. It validates the input, applies a 60-second timeout (a tool can override
it), truncates long results, and records an activity event. A turn's `ToolCtx` says who is calling
(chat or agent, with the agent's trust flag) and may carry a `budget` object that caps the number
of calls and sets a deadline. The budget is shared by reference between the orchestrator and the
bridge, so keep it a plain object.

**Brian's MCP server and the bridge.** Subscription accounts cannot use in-process tool calling, so
they get the same tools over MCP. `McpBridge` (`src/main/mcp/bridge.ts`) is the server: it
listens on 127.0.0.1 on a random port and speaks MCP's Streamable HTTP transport, one request and
one JSON answer at a time, with no session state. For each CLI turn with tools it opens a session:
a random bearer token bound to that turn's context and tool list. The command-line tools connect
to it themselves, so nothing is started in between:

- Claude Code gets `--mcp-config <file>`. The file, in `mcp-tokens/` with owner-only permissions,
  names the endpoint and carries the token as an `Authorization` header.
- Codex gets `-c mcp_servers.brian.url=…` and `bearer_token_env_var="BRIAN_MCP_TOKEN"`, and the
  token in that variable of its own environment. `shell_environment_policy.exclude` keeps the
  variable from the commands the model runs.

The token is never on a command line. A request is answered only when it carries a live token, is
addressed to `127.0.0.1:<port>` and has no `Origin` header, so a web page cannot use the port.
Closing the session revokes the token and deletes the file. Proposals and the dial stay in the
main process, because the registry is called there. `NO_PROXY` is extended with `127.0.0.1` for
both tools, so a proxy named in your environment is not put in between.

**External MCP servers.** `McpClients` (`src/main/mcp/client.ts`) connects to servers the user
adds: local stdio servers and remote Streamable HTTP servers, with OAuth where needed. Their tools
join the registry as `<server>__<tool>`. Tokens and client secrets are stored encrypted. A tool is
read-only unless the user marks it as a write or its annotations say it is destructive. OAuth
client registration happens only when the user clicks Log in; a background connection that needs
authentication just reports "needs login". CLI accounts reach external tools through Brian's own
server, so one configuration covers every backend and Brian holds every token.

## Jobs and long-running work

Anything that takes more than a moment (a review, an agent run, a pipeline stage, an
investigation, a fix, an embedding backfill, a proposal's execution) is a job. `Jobs`
(`src/main/jobs/jobs.ts`) gives each one a row in `processes` and a step-by-step log in
`process_logs`, which is what the Processes tab shows.

- At most three queued jobs run at once (`MAX_CONCURRENT`); the rest wait as pending. A job started
  with `queued: false` runs at once, which is used for quick writes and for an agent that only
  starts another job, so the queue cannot deadlock.
- The caller gets a `JobHandle`: `await handle.ready` before starting work, call `progress()` and
  `log()` as it goes, `check()` between steps, and `end()` exactly once.
- Stop aborts the handle's `AbortSignal` and runs the callbacks registered with `onCancel` (for
  example, aborting the orchestrator turn). A stopped job ends with the text "Stopped by you" and
  never pushes or posts.
- Every command-line subprocess is spawned through `ProcessRegistry`
  (`src/main/platform/procs.ts`) in its own process group, and is sent SIGTERM and then SIGKILL on
  abort and on quit, so no orphan keeps running.

**After a restart.** At startup each feature marks the rows a quit left unfinished: streaming
messages become aborted, and running reviews, comment reviews, conflict resolutions, agent runs,
investigations, fixes and processes are marked as failed with an "Interrupted" message. They can
be retried from the Processes tab where the job recorded its arguments. Pipeline runs are the
exception: a run that was in progress re-enters its current stage. That works because
`pipeline.shutdown()` is called before `jobs.cancelAll()` in the quit handler, which stops the
engine from recording the cancelled stages as stopped. Keep that order.

**Where the long-running features live.**

| Work | Module | Notes |
| --- | --- | --- |
| PR review | `src/main/github/reviews.ts` | Agent reviews run Claude Code in a read-only worktree at the PR head; other accounts review the diff in one turn. The result is a brain note and a draft GitHub review. |
| Review follow-up | `src/main/github/reviewThreads.ts` | Tracks threads from a posted review and checks them after replies or pushes. |
| Comment review, conflict resolution | `src/main/github/` | Both end in proposals; conflict resolution works in a worktree. |
| Pipeline | `src/main/pipeline/engine.ts` | A state machine over `pipeline_runs`; each stage handler returns an outcome (next, go to, wait, pause, done, stopped) that one function applies. A run keeps the pipeline definition it started with. |
| Agent run | `src/main/agents/runner.ts` | One orchestrator turn that ends with a fenced `brian-agent` JSON block, or a call that starts an existing job (review, investigation, consolidation, brief). |
| Investigation | `src/main/oncall/investigator.ts` | One turn with log-source tools under call, time and cost limits; the report is a brain note. |
| Fix | `src/main/oncall/fixer.ts` | A read-only planning run, then a coding agent per repository, then a `github.open_pr` proposal. |
| Issue work | `src/main/issues/issueWorker.ts` | A read-only planning run from the issue, then on the user's go a coding agent, the tests and a local commit, then a `github.open_pr` proposal. The worktree of a commit is kept until that proposal is decided. |
| Coding agent | `src/main/code/worktreeAgent.ts` | A worktree per job under the data folder, a Claude Code or Codex run, verification commands, a local commit. Never touches the user's checkout. `runCommand` is the only place a repository's command is started: it refuses while `code.run` is at Observe and wraps the command with `src/main/code/sandbox.ts`. |

Models return structured results as fenced JSON blocks (`brian-review`, `brian-agent`,
`brian-investigation` and others). Parse them with `lastFencedJson` (`src/main/lib/fencedJson.ts`),
not a regular expression, because models put code fences inside JSON strings.

## Monitors, events and the inbox

**Monitors.** A monitor is an object with an `id` and a `poll()` that must not throw.
`MonitorScheduler` (`src/main/platform/monitors.ts`) runs each on a schedule and skips a tick
while the previous poll is still running.

| Monitor | Schedule | What it does |
| --- | --- | --- |
| GitHub (`src/main/github/monitor.ts`) | Every few minutes (`github_poll_minutes`, default 3) | Searches PRs through `gh api graphql` in two steps (light search, then details for new or changed PRs), stores them in `prs`, and diffs each against its stored row to produce events. |
| On-call (`src/main/oncall/monitor.ts`) | Seconds while on call; off call it checks the schedule every minute and fetches alerts rarely | Checks whether the user is on call, fetches open alerts, groups them into incidents, and emits alert events. |
| Model catalogue (`src/main/providers/catalog.ts`) | Hourly tick, acts every `models_refresh_days` | Refreshes model lists; new models arrive disabled. |

Most polls find nothing new, and the windows answer a `prs:changed` or `oncall:changed` push by
loading whole lists again. So the GitHub and on-call monitors compare what the windows list
(the stored rows, comment counts and unread events) with what they last announced, and send
`...:changed` only when it differs. Otherwise they send `prs:polled` or `oncall:polled`, on
which a view reloads only the monitor's status. A new write that a view lists must be part of
that comparison (`announce()` in each monitor).
| Usage sync (`src/main/usage/usageSync.ts`) | At startup, on an interval (`usage_sync_minutes`), after subscription turns, on demand | Reads subscription limit windows and provider-reported spend. Failover reads the windows. |

Usage sync keeps its own timer; the others run on the scheduler. The GitHub and on-call monitors
record a baseline on their first poll, so connecting a source does not raise everything that was
already open. After each on-call poll the order is fixed: the on-call check first (it gates
everything), then automatic acknowledgement, then the stale-proposal sweep, then events. Keep
acknowledgement ahead of anything slow, because the alerting system escalates an unacknowledged
alert after a few minutes.

A PR's `updatedAt` on GitHub does not change when checks finish or the base branch moves. Code
that needs fresh CI or merge state for someone else's PR must poll with `{ manual: true }`, as
writes and the Refresh button do. `gh api graphql` exits with status 1 when one alias in a batched
query fails even though the rest returned data; pass `{ partialData: true }` for batched lookups.

**Events.** Monitors emit events on an in-process `EventBus` (`src/main/agents/events.ts`), named
like `pr.review_requested` or `alert.opened`. The agent scheduler matches each event against
enabled agents, and the pipeline engine listens for auto-start. Each event has a dedupe key, so
the same event never runs an agent twice. Some events exist only on the bus and never reach the
inbox.

**The inbox.** `Inbox` (`src/main/inbox/inbox.ts`) is a merged view over several `InboxSource`s:
stored notifications, waiting proposals, flagged agent runs and paused pipeline runs. It is not a
table of its own. Notifications about one PR are stored one row per event and grouped into one
inbox row per PR when listed; deduplication, tiers and banners stay per event. Alerts are not
inbox items; they live on the On-call page with their own badge.

**Notifications and the tray.** `NotificationCenter.notify` (`src/main/inbox/notifications.ts`)
stores a notification (idempotent through a dedupe key), decides its tier (attention, activity or
off; mutes lower attention to activity), and shows a native banner for attention items outside
quiet hours. Storing it triggers `inbox.changed()`, which recounts the attention items, sets the
menu-bar title and the dock badge, and pushes `inbox:changed` to the renderer. `bannerNow` shows a
banner without a stored row, which is how alerts notify. Quiet hours are on by default (evenings
and weekends), so a test that expects a banner must set them.

## The brain

The brain is Brian's local knowledge store: the user's profile, notes, and search over them. It is
built to keep token cost down.

- **Notes** are rows in `brain_notes` with a kind (note, review, investigation, digest, episodic
  and others) and a scope. Reviews, investigations and pipeline reports are stored as notes, so
  they are searchable like anything else. `repos.brainNotes.onChange` tells listeners about
  creates, updates and deletes; a delete is announced before the row goes, because the indexer
  needs the chunk ids, and an update always moves `updated_at` forward, because embedding
  freshness depends on it.
- **Embeddings** are optional. The user must pick an embedding account; Brian never sends notes to
  a provider just because a key exists. `BrainIndexer` (`src/main/brain/indexer.ts`) splits notes
  into chunks, redacts secret-looking strings, embeds on write (batched and debounced), and runs a
  backfill job for notes without vectors. Only note titles and bodies are embedded.
- **Retrieval** is hybrid (`src/main/brain/search.ts`): FTS5 results and vector results are fused
  by reciprocal rank. Without embeddings, or when the embedding call fails, it is full-text only.
  "Auto-context" retrieves notes for a turn under a token cap.
- **Digests** (`digests.ts`) are short summaries per repository, runbook or agent, kept current by
  a cheap-tier model and mirrored as notes. **Episodic notes** (`episodes.ts`) are one to three
  lines on what a run learned. **Consolidation** (`consolidation.ts`) runs nightly as an agent,
  merges and prunes episodic notes, and turns repeated facts into profile suggestions that the
  user applies by hand. All of this background work goes through `CheapModel` (`cheap.ts`), which
  runs one-shot turns on the cheap tier with the normal account policy and usage recording.
- **Context trimming** (`src/main/chat/contextTrim.ts`): when replayed history does not fit the
  model's window, the oldest middle messages are dropped in pairs. The first exchange and the last
  six messages stay, and the note that turns were omitted goes into the first kept user message so
  roles keep alternating.
- **Prompt caching** (`src/main/backends/anthropicCache.ts`): the Anthropic backend marks up to
  four cache breakpoints. The cache is a byte-exact prefix match, so the rule for anyone touching
  prompts is: nothing that changes per turn (timestamps, retrieved notes, counters) may appear
  before the last breakpoint. Retrieved notes travel in `TurnRequest.context`, after the prompt,
  and the stored user message is exactly what was typed. `withBreakpoints` copies the messages;
  never put `cache_control` on the loop's own array.

Test builds skip the brain's background work unless `BRIAN_BRAIN_BACKGROUND=1`, so a test never
uses a real login unasked. Built-in brain agents have seed keys that start with `brain-` and write
no episodic notes about their own runs.

## Conventions

- **A feature owns its pieces.** A new feature adds its own repository file, its own IPC schema
  and handler files, its own shared module and its own startup wiring, and registers them with the
  composing `index.ts`. Do not grow a shared file with feature logic.
- **Services take their dependencies as a `deps` object** of narrow interfaces, and are connected
  in `src/main/app/`. Where two services need each other, the wiring passes a small callback or a
  reference that is filled in later; services do not import each other's instances.
- **Unit tests run under Electron's Node and cannot import `electron`.** Keep `electron` imports in
  the entry, `app/`, and the few classes that need them (tray, notifications, the Keychain-backed
  secret stores). Everything else receives an interface, which is also what makes it testable.
- **All writes go through proposals.** See "How a write happens". Add a task kind and an executor;
  never call a write method from a handler, a tool or an agent.
- **Secrets go through the secrets store only.** `KeychainSecrets` (per account) and
  `KeychainKeyedSecrets` (by name, used for MCP tokens and on-call keys) encrypt with Electron's
  `safeStorage` and store ciphertext in the database. Never put a secret in `settings`, a log, a
  prompt, a command line or an exported settings file.
- **Nothing user-specific ships in the app.** No names, logins, home paths or organisation names
  in code, tests, fixtures or documentation; identity such as the GitHub login is looked up at
  runtime. `test/portability.test.ts` fails if the current machine's identity or an absolute home
  path appears in shipped files. Use invented names such as `acme/web` in tests.
- **Validate at every boundary.** IPC payloads, command-line output, model output and executor
  actions are all parsed with zod.
- **Record activity in the main process.** Call `tracker.track()` where an action completes, never
  from the renderer.
- **Test switches work only in test builds.** Overrides that point Brian at fake vendor endpoints,
  skip onboarding or shorten polling are read only when `BRIAN_TEST=1`, through `testEnv()` and
  `testing()` in `src/main/platform/testMode.ts`, and a release build compiles them out. A new one
  must follow the same rule. The list is in [testing.md](testing.md).
- **Keep in-page help in step with behaviour.** The help texts in the renderer's `HowTo` component
  describe how pages work; update them when a page changes.

### The renderer

The renderer is a single React app with no router. `App.tsx` renders the sidebar and switches on
`view`, a `NavTarget` held in the data store; the main process can also navigate it by pushing
`app:navigate` (for example when a banner is clicked). The onboarding wizard replaces the whole
shell while it is open.

- `views/` holds one component per page, with folders for the larger ones. `components/` holds
  pieces used by more than one view.
- `stores/` holds two zustand stores. The data store keeps lists that many views share (accounts,
  providers, models, personas, conversations, task kinds, tools, jobs, badge counts) and reloads
  each when its `...:changed` push arrives. A component names the fields it reads,
  `useData('accounts', 'showError')`, and renders again only when one of them changes; the hook
  takes no call without a field. The chat store keeps streaming state for turns. A view that is
  the only reader of some data fetches it itself and subscribes to the relevant push channel.
- All calls go through `api.invoke(channel, payload)`, which is fully typed from the contract and
  throws an `Error` with the main process's message on failure. Views pass errors to the store's
  `showError`, which shows a toast.
- The smoke suite finds elements by visible text, ARIA role and `data-testid`. Renaming a button,
  a tab or a test id can break a smoke check, so search `e2e/` for the old text before changing
  it.
- Styling is plain CSS in `styles.css`, with light and dark themes driven by
  `prefers-color-scheme`; the main process sets `nativeTheme.themeSource` from the theme setting.
