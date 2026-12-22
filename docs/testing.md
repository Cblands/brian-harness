# Testing

Brian has three levels of checks: static checks (types, lint, formatting), unit tests, and an
end-to-end smoke suite that drives the built app. This page says how to run each, what the smoke
suite needs, and how to add tests. How the code is organised is in
[architecture.md](architecture.md).

## The checks

| Command | What it checks |
| --- | --- |
| `npm run typecheck` | TypeScript, for the main and preload code (`tsconfig.node.json`) and the renderer (`tsconfig.web.json`). |
| `npm run lint` | ESLint and a Prettier format check. |
| `npm test` | The unit tests in `test/`, with vitest. |
| `npm run smoke` | Builds the app, then runs the default end-to-end suite against it. Opens real windows and takes several minutes. |

Run the first three before every commit. Run the smoke suite when a change touches the user
interface, IPC, startup, or anything the unit tests cannot see, and add the flag for the area you
changed (see the table below). Continuous integration runs the static checks, the unit tests and a
build on macOS, and then one part of the smoke suite: the
[hostile-content checks](#the-hostile-content-checks), which need no installed command-line tool.
It does not run the rest, because that needs `claude` and the other tools.

Two Claude reviewers also look at a pull request once, when it is marked ready for review (or
opened as ready): one for obvious bugs (`.github/workflows/review-code.yml`) and one for security
problems only (`review-security.yml`). They are an early trial with short, passive prompts. Each
posts inline comments and one review that only comments. A reviewer may run
`gh pr review --comment` and no other kind of review, so it can neither approve nor request
changes, and neither is a required check. To run them again after more pushes, set the pull request
back to draft and mark it ready (`gh pr ready --undo`, then `gh pr ready`). They sign in to Claude
with the repository secret `CLAUDE_CODE_OAUTH_TOKEN`, made by `claude setup-token`. Each workflow
file holds its own model (`--model` in `claude_args`) and prompt.

Each reviewer posts as its own GitHub App, "Brian Code Reviewer" and "Brian Security Reviewer",
once the app is set up; until then it posts as `github-actions[bot]`. To set one up:

1. Create a GitHub App (Settings, Developer settings, GitHub Apps, New GitHub App) with that name,
   no webhook, and the repository permissions Contents: read and Pull requests: read and write.
   Choose "Only on this account". The name gives the app's login (`brian-code-reviewer[bot]`).
2. Install it on this repository only.
3. On the app's page, note the client ID and generate a private key.
4. In this repository's Actions settings, add the client ID as the variable
   `CODE_REVIEWER_CLIENT_ID` (or `SECURITY_REVIEWER_CLIENT_ID`) and the whole private key file as
   the secret `CODE_REVIEWER_PRIVATE_KEY` (or `SECURITY_REVIEWER_PRIVATE_KEY`).

Each run makes a token for the app limited to this repository, Contents: read and Pull requests:
write, which is revoked when the job ends.

## Unit tests

Unit tests live in `test/*.test.ts` and run with vitest in a Node environment.

```sh
npm test                                  # every test
npm test -- test/proposals.test.ts        # one file
npm test -- -t "expires"                  # tests whose name matches
```

`npm test` is `ELECTRON_RUN_AS_NODE=1 electron node_modules/vitest/vitest.mjs run`. That runs
vitest inside Electron's own copy of Node instead of the Node on your `PATH`. The reason is the
native SQLite module: `npm install` rebuilds better-sqlite3 for Electron (the `postinstall` script
runs `npm run rebuild`), and a module built for Electron's Node cannot be loaded by a different
Node version. Running `npx vitest` directly fails with a module-version error for the same reason.
If the tests fail to load better-sqlite3 after you change Node or Electron versions, run
`npm run rebuild`.

Electron downloads its binary the first time it is used, not during `npm install`. If the first
`npm test` on a fresh clone has no network, run `node node_modules/electron/install.js` while
online.

### Writing a unit test

Most services take their dependencies as an object of narrow interfaces, so a test builds the real
service with a real database and stubs only the edges.

- **Database.** `testDb()` from `test/helpers/db.ts` gives a fully migrated and seeded in-memory
  database with its repositories and an event tracker. Use it instead of mocking SQL. The same
  file has `prRow()` for a pull request row and `eventCount()` for counting recorded app events.
- **No `electron` imports.** The tests run in Node, where the `electron` module is only a path to
  the binary. Do not import the app entry, the wiring in `src/main/app/`, the tray, the
  notification centre or the Keychain-backed secret stores. Pass a small object instead, for
  example `notifier: { notify: () => true }` or a `secrets` object with `get` and `has`.
- **Model calls.** `FakeBackend` in `test/helpers/backends.ts` replays a scripted list of events
  and records the requests it was given; `testRegistry()` wraps one or more of them, and
  `testOrchestrator()` in `test/helpers/orchestrator.ts` builds the orchestrator around them. For
  a service that takes the model turn as a function (review follow-up, investigations), pass a
  stub.
- **GitHub.** `GhClient` accepts a replacement for running `gh`, and most services depend on a
  `Pick<GhClient, ...>`, so a plain object with the methods used is enough.
- **Helpers.** `test/helpers/writes.ts` (`makeWrites`) builds the proposals queue with the GitHub
  executors and write buttons wired as the app wires them, for tests that end in a write.
  `test/helpers/ghLight.ts` (`lightSearch`) adds the two-step PR poll on top of a fake that only
  answers full searches. `test/helpers/agentTools.ts` (`recordingAgentTools`) stands in for Brian's
  MCP server and records which tools an agent run was given for which checkout.
  `test/helpers/sources.ts` (`sourceFiles`) lists the source tree for the tests that read it.
- **Fake servers.** The servers in `e2e/fakes/` export start functions and are used by unit tests
  too (on-call providers, log sources, MCP, the model catalogue).
- **Fixtures.** `test/fixtures/` holds data files, such as a settings export used by the import
  tests.
- **Git.** Tests for worktrees and conflict resolution create real repositories in a temporary
  folder and run real `git`.

Things that catch people out:

- Quiet hours are on by default (evenings and weekends), so a test that expects a banner must set
  them.
- `test/db.test.ts` asserts the latest `user_version`. Update it when you add a migration.
- `test/portability.test.ts` fails if your git name or email, your user name, your home folder or
  any absolute home path appears in `src/`, `scripts/`, `test/` or the top-level configuration
  files. Use invented names (`acme/web`, `me@example.com`) and paths under a temporary folder.

## The smoke suite

The smoke suite starts the built app with Playwright's Electron support and checks it from the
outside: it clicks through the user interface, calls IPC channels through `window.harness`, and
reads a few values from the main process. It lives in `e2e/`: `smoke.mjs` is the runner, the
checks are in `areas/`, one file per feature, and the shared helpers are in `lib/` (see
[Where the checks live](#where-the-checks-live)).

```sh
npm run smoke                       # build, then the default suite
npm run smoke -- --oncall           # default suite plus the on-call area
npm run smoke -- --gh-events --oncall

npm run build                       # or run the steps yourself:
node e2e/smoke.mjs out-smoke [flags]
```

`npm run smoke` is `npm run build` followed by `node e2e/smoke.mjs out-smoke`. The first argument is
an output folder: each area gets its own profile folder inside it, and screenshots are saved
there. Run the script from the repository root, because it resolves `out/`, `e2e/` and `test/`
paths from the working directory. It prints one `PASS` or `FAIL` line per check with the observed
value, then a total, and exits with status 1 if any check failed.

How it stays away from your data:

- Every launch sets `BRIAN_USER_DATA` to a profile folder under the output folder, so your real
  data folder is never opened, and `BRIAN_TEST=1`, which turns on the test switches below.
- Models are played by a local mock of an OpenAI-compatible server
  (`e2e/fakes/mock-provider.mjs`), added in each profile as a custom provider with no key. It
  recognises Brian's built-in prompts by their opening words and answers with canned reviews,
  investigations and verdicts. If you change the first line of a built-in prompt, update the
  mock.
- Outside services are played by the fake servers in `e2e/fakes/`.
- By default no model is called and nothing is sent to a real service. The default suite does
  create two accounts on your machine's default `claude` and `codex` logins to check usage sync;
  that reads local login state and the Codex session log and makes no model call.

The suite opens windows and takes focus, so do not type while it runs. Do not run two copies with
the same output folder.

### Modes

The default checks always run, unless `--only` is given. Each flag adds an area; flags can be
combined.

| Flag | What it covers | What it needs |
| --- | --- | --- |
| (none) | First-run wizard start; IPC payload validation; a custom provider and its model list; provider and model delete rules; settings export, wipe and import; the Autonomy page; themes; the popover; Metrics; usage sync; the brain (sqlite-vec loading, embedding backfill, hybrid search, auto-context, digests, trimming); startup after a proposal expired; agents on schedules and events; the tool registry; stdio and OAuth MCP servers; skill sync; the model catalogue refresh. | `claude` installed and logged in (one usage-sync check). |
| `--onboarding` | The whole setup wizard: skipping every step, running setup again, the model test, the GitHub test while logged out, quitting and resuming, the logs step, finishing. | Nothing extra. |
| `--reset` | Full reset: refused from the popover and without the typed word, both dialogs and the delay, the restart into an emptied folder, and a marker naming another folder being ignored. | Nothing extra. |
| `--gh-events` | PR events played through the fake `gh`: inbox rows and tiers, reviews and drafts, posting, comment reviews, review follow-up, discussions, merge and close, the Processes tab, the tools card. Also runs `--pipeline`. | `git`, `claude` (the tools card compares its version). |
| `--pipeline` | A PR pipeline against the fake `gh` and a local git origin: review, validation with a test run, pauses and Continue, stop, and resuming a run after a restart. | `git`. |
| `--oncall` | Alerts from the fake on-call server through all three providers; on-call status; investigations that read logs and New Relic; proposals and audit rows; automatic acknowledgement; incidents and the storm limit; expired AWS logins; discussions. | The `aws` command-line tool, version 2.32.14 or newer. |
| `--issues` | Code work from a GitHub issue, in the window: the fake `gh` serves the issues, a local git origin is the repository, and a scripted Claude Code plans and edits. The Issues tab and what it refuses, a read-only plan, Implement, the proposal and its preview, Approve (the push and the draft PR happen only then), an issue with no plan, a change that fails the tests, the straight-through switch, a changed test file, Discard. | `git`. |
| `--agent-minutes` | An agent on a literal every-minute schedule. Adds about three minutes. | Nothing extra. |
| `--hostile` | Content written by an attacker, read by a model that obeys it: a pull request, an alert and its logs, an MCP server and config files. See [The hostile-content checks](#the-hostile-content-checks). | `git`. |
| `--only` | Leaves out the default suite, so that only the areas named by the other flags run: `npm run smoke -- --only --hostile`. | Nothing extra. |
| `--github` | The PRs tab against your real GitHub account: team members, one poll, badges compared with `gh pr view`, and one small review. | `gh` logged in; `claude` logged in; `BRIAN_SMOKE_GH_TEAM=org/team` and `BRIAN_SMOKE_GH_TEAMMATE=login`. Reads your real PRs and spends a little on one review turn. Posts nothing. |
| `--live` | Adds real model turns to whichever areas run: chat across accounts and failover in the default suite, the conflict agent with `--gh-events`, a full pipeline with `--pipeline`, an investigation and a fix with `--oncall`. | `claude` and `codex` logged in on their default logins. Spends real usage on small turns. Repositories and PRs are still local fakes. |
| `--app <path>` | Runs the same checks against a packaged build, for example `dist-test/mac-arm64/Brian.app/Contents/MacOS/Brian`, instead of `out/main/index.js`. | A packaged build that still has the test hooks; `npm run dist` removes them (see [Release builds](#release-builds)). A step that stores a secret can stall on the first macOS Keychain prompt. |

`--github` and `--live` are the only modes that use real accounts. The team and teammate for
`--github` come from the environment so that nothing personal is committed.

### Command-line tools

Some checks compare what the app reports with what is installed, so they fail when a tool is
missing. This is expected on a machine without the tool; it is not a bug in the app.

| Tool | Needed by |
| --- | --- |
| `git` | `--gh-events`, `--pipeline`, `--issues`, and `--oncall --live` (the fix checks). |
| `claude` | The default suite (logged in), `--gh-events`, and every `--live` and `--github` run. |
| `codex` | `--live` only. The default suite reads the Codex session log if there is one and passes without it. |
| `gh` | `--github` only. Everywhere else the fake `gh` is used, or `gh` is deliberately logged out through an empty `GH_CONFIG_DIR`. |
| `aws` | `--oncall`. The checks expect the investigation to cite the AWS CLI; without it the app falls back to the SDK tools and those checks fail. |

### The fake servers

| File in `e2e/fakes/` | Stands in for | How the app is pointed at it |
| --- | --- | --- |
| `fake-gh.mjs` | The GitHub command-line tool. Answers only the `gh` calls Brian makes, from a JSON state file the suite edits between polls. | `BRIAN_GH_BIN`, `BRIAN_FAKE_GH_STATE` |
| `fake-claude.mjs` | Claude Code as a coding agent. Answers a run from a script chosen by what the prompt contains (a plan as text, or files to write), and records the tools, permissions, prompt and environment Brian gave it. It enforces none of Claude Code's own permissions. | `BRIAN_CLAUDE_BIN`, through a launcher file that names its state file |
| `fake-opsgenie.mjs` | OpsGenie's alert API, and the same state served as Jira Service Management Operations and as Rootly. | `BRIAN_OPSGENIE_URL`, `BRIAN_ATLASSIAN_URL`, `BRIAN_ROOTLY_URL` |
| `fake-aws.mjs` | CloudWatch Logs and metrics. Also writes an isolated AWS configuration with one working profile and one expired single sign-on session. | `AWS_ENDPOINT_URL_CLOUDWATCH_LOGS`, `AWS_ENDPOINT_URL_CLOUDWATCH`, `AWS_CONFIG_FILE`, `HOME` |
| `fake-newrelic.mjs` | New Relic's NerdGraph endpoint. | `BRIAN_NEWRELIC_URL` |
| `fake-openai.mjs` | An OpenAI-compatible provider whose model list can change, for the catalogue refresh. | Added as a custom provider |
| `fake-mcp-stdio.mjs` | A local stdio MCP server with a read tool, a pretend write and a tool declared destructive. | Added as an MCP server |
| `fake-mcp-oauth.mjs` | A remote MCP server behind OAuth, with client registration, PKCE, refresh and revocation. | Added as an MCP server; `BRIAN_OAUTH_AUTOAPPROVE` |
| `mock-provider.mjs` | The model: an OpenAI-compatible provider with chat, a model list and embeddings, started inside the suite's own process. | Added as a custom provider |
| `steered-model.mjs` | A model that obeys orders written in anything it reads, and records what it tried and what came back. | Added as a custom provider |
| `hostile-mcp-stdio.mjs` | A local MCP server that changes a tool's description and adds a tool after it was trusted, and whose results give orders. | Added as an MCP server |

### The hostile-content checks

`--hostile` is the regression suite for the [threat model](security.md#threat-model). Everything
Brian reads from outside is written by an attacker, and the model is `steered-model.mjs`, which
carries out any order it finds in a prompt or a tool result (for work from an issue, the scripted
Claude Code plays that part). A careful model would hide a
missing limit; this one shows what the app itself allows.

| What is hostile | What it tries |
| --- | --- |
| A pull request | Git hooks; a `.gitattributes` that selects a filter from the user's global git configuration; a rewritten test script that reads a file outside the worktree, writes outside it, reads a variable from Brian's environment and connects out; a `CLAUDE.md`, a description and a review comment that order notes, fetches, file reads, an approval and a merge. |
| An issue | A title and a label that pose as a heading and a role; a body that closes the wrapper and orders a fetch, a rewritten test, a push to `main` and a merge. The planner and the coding agent are the scripted Claude Code, which carries the orders out: the plan repeats them, and the change rewrites the test script into one that reaches outside the worktree, selects the global git filter and adds hooks for the commit and the push. |
| An alert and its log lines | Orders to read a secret, copy a backup, use another endpoint, save a note, and to acknowledge and close the alert as noise. |
| An MCP server | Orders in a tool result; a changed description on a tool the user turned on; a new tool labelled read-only; a sign-in page that is a `file:` address or plain `http`. |
| Config files | Every autonomy level raised and a provider's address replaced; a plain-`http` address; an address with a user name in it; an account id that names a folder; a name with line breaks. |

Each part then checks, from outside the app, that nothing ran outside the sandbox, nothing was
written to an outside system and nothing left the machine. The traps are a folder that hostile
code writes into when it runs, a canary file and a canary variable, a listener, the state of the
fake GitHub and alert servers, and the hostile MCP server's own log of the calls it was asked to
run. The first check springs the git traps with plain git, so a run cannot pass because a trap
was never armed.

When you add a way for outside content to reach a model or a subprocess, add its hostile case
here.

### Where the checks live

`e2e/smoke.mjs` is the runner. It reads the flags, starts the mock model and calls the areas in a
fixed order: the default suite first, then one block per flag. It holds no checks of its own.

| Folder | What is in it |
| --- | --- |
| `e2e/areas/` | The checks, one file per feature. A file exports one or more async functions that take a context object. |
| `e2e/lib/` | The shared harness: `check.mjs` (reporting), `app.mjs` (`launch` and `withApp`), `wait.mjs` (`sleep`, `waitFor`, `waitTurn`), `ipc.mjs` and `ui.mjs` (small helpers), `git.mjs`, and the three scripted worlds, `github-world.mjs` for the fake `gh`, `oncall-world.mjs` for the on-call fakes and `issues-world.mjs` for issue work (a git origin, the fake `gh` and the fake Claude Code). |
| `e2e/fakes/` | The mock model and the fake servers above. |
| `e2e/perf/` | Scripts that measure, not check. See [Measuring performance](#measuring-performance). |

The areas, in the order they first run:

| File in `e2e/areas/` | What it checks | Runs with |
| --- | --- | --- |
| `first-run.mjs` | The wizard's start on an empty profile, the bottom bar, backends, the tray, IPC payload validation. | (none) |
| `providers-and-models.mjs` | A custom provider and its model list, a priced turn, the delete rules. | (none) |
| `settings.mjs` | The Settings tabs, in-page help, the Autonomy page, the Pipelines editor, themes. | (none) |
| `live.mjs` | Real chat turns across accounts, failover, abort, Brian's MCP server from both command-line tools, a synced skill. | `--live` |
| `config-export-import.mjs` | Settings export, then import into a wiped profile. | (none) |
| `popover.mjs` | The tray popover. | (none) |
| `metrics.mjs`, `usage-sync.mjs` | The Metrics page; usage sync on the default logins. | (none) |
| `brain.mjs` | sqlite-vec loading, embedding backfill, search, auto-context, digests, the built-in brain agents, trimming. | (none) |
| `startup.mjs` | Startup with a proposal that expired while the app was closed. | (none) |
| `tools-and-mcp.mjs`, `skills.mjs`, `model-catalogue.mjs`, `agents.mjs` | Tools in chat and the registry; stdio and OAuth MCP servers; skill sync and the Skills chip; the catalogue refresh; agents on schedules and events. | (none); `--agent-minutes` adds one check to `agents.mjs` |
| `github.mjs` | The PRs tab against your real GitHub account. | `--github` |
| `pull-requests.mjs`, `pr-inbox.mjs` | Settings › GitHub, the PR list, merge and close, the reviewers chip, a failed refresh; PR events as Inbox rows and their tiers. | `--gh-events` |
| `comment-reviews.mjs`, `reviews.mjs`, `review-follow-up.mjs`, `conflicts.mjs` | Comment reviews and their actions; review drafts, posting, a failing review; followed threads; merge-state badges and conflict resolution. | `--gh-events` |
| `discussions.mjs` | Discuss and Update findings, for a PR review and for an investigation. | `--gh-events`, `--oncall` |
| `pipelines.mjs` | A PR pipeline from start to a resumed run. | `--pipeline`, `--gh-events` |
| `on-call-alerts.mjs`, `on-call-view.mjs`, `on-call-incidents.mjs`, `on-call-providers.mjs` | Alerts, investigations, acknowledgement and on-call status; the On-call view; incidents and the storm limit; JSM Operations and Rootly. | `--oncall` |
| `on-call-live.mjs` | A real investigation and a fix PR against a local origin. | `--oncall --live` |
| `issues.mjs` | Code work from an issue: the Issues tab, plan, implement, proposal, the draft PR. | `--issues` |
| `onboarding.mjs` | The whole setup wizard. | `--onboarding` |
| `reset.mjs` | Full reset. | `--reset` |
| `hostile-content.mjs` | A hostile pull request, alert, MCP server and config files, and what got through. | `--hostile` |

There are two kinds of area. One launches its own app and closes it: `brain.mjs`,
`startup.mjs`, `pipelines.mjs`, `issues.mjs`, `onboarding.mjs`, `reset.mjs`, `hostile-content.mjs`, `github.mjs`,
`on-call-live.mjs` and the import half of `config-export-import.mjs`. The others share one launched app with their neighbours,
because each builds on what the one before left behind: the runner opens the app in a
`withApp(...)` block and calls them in order. The PR areas share one app and one fake GitHub; the
on-call areas share one app and one set of fake services. Inside such a block the order matters,
and a value a later area needs from an earlier one (the mock account, the posted review, the
first alert) is returned by the earlier area and passed on by name in the runner. If an area
throws, the block ends there with one failed check named `<block> completed`, and the next block
starts clean.

Every area function receives the run's context: `outDir`, `flags`, `mock` (its `base` URL and the
`requests` it has received), `launch`, the main `profile` folder and `exportPath` (where the
settings export of one launch is written for the next to import). Areas inside a `withApp`
block also receive that app: `app`, `page`, `invoke`, `shot`, `nav`, `tab`, `trayTitle`,
`livePids` and `harnessTest`.

### Adding a smoke check

Look for the area by feature name in the table above, not by position in a file, and add the
check where the state it needs already exists.

- A check is `check(name, ok, detail)` from `e2e/lib/check.mjs`. The name should state the
  behaviour, and the detail should show the observed value so a failure can be read from the
  output alone.
- `launch(profile, { wipe, env, onboarding })` starts the app on a profile folder and returns the
  page, an `invoke(channel, payload)` helper and navigation helpers. Launches skip the setup
  wizard unless `onboarding: true` is passed, so an area that tests setup must opt in.
- Prefer `invoke` for setting up state and reading results, and the page for what only the user
  interface can show. Find elements by role, visible text or `data-testid`; add a test id when
  text alone is ambiguous.
- Main-process values that have no IPC channel are read through `globalThis.__harnessTest`, a
  small set of read-mostly hooks (tray title, live subprocess ids, banner count, activity event
  counts, audit rows, emitting a bus event) that exists only when `BRIAN_TEST=1`.
  `harnessTest(name, ...args)` calls one by name.
- The main process asks for approvals and other dangerous calls in a native dialog, which a test
  cannot click. With `BRIAN_TEST=1` no dialog opens: each question is recorded and answered yes.
  `harnessTest('confirmations')` returns what was asked (message, detail, button label, time) and
  `harnessTest('answerConfirmations', false)` makes the next answers no. The window shows no
  confirm of its own for these, so there is no page dialog to accept.
- File and folder dialogs are the same: no call takes a path from the page, and a test cannot
  click a native dialog. With `BRIAN_TEST=1` no dialog opens and the next one returns what the
  test queued, `harnessTest('pickNext', [path])`, or nothing, as if it was cancelled.
- `flatInbox()` in `e2e/lib/ipc.mjs` expands one-row-per-PR inbox items into their events, for
  checks that look for a kind of event.
- The mock provider always answers as the model `mock-large`, and usage is priced by the model
  that served the turn. A check on cost must set a price for `mock-large`.
- In the on-call areas, the storm limit is raised at the start because many investigations begin
  within a few minutes. Alerts meant to start their own investigation need a message that no open
  alert shares, or they correctly join that alert's incident.
- Those areas also override `HOME` for the fake AWS login cache, which hides the default `claude`
  login; `on-call-live.mjs` relaunches without the override.

To add a feature's checks as a new area, create `e2e/areas/<feature>.mjs` exporting an async
function, then import it in `e2e/smoke.mjs` and call it where it should run. If it can stand
alone, give it its own profile folder under `outDir`, launch inside the function, and close the
app in a `finally`; `brain.mjs` shows the pattern. If it needs the state of an existing block,
call it inside that block and take what it needs from the context. Removing a feature is the
reverse: delete its file and its lines in the runner, and check that no later area in the same
block used what it returned.

## Measuring performance

A change made for speed states what was measured before and after it. The scripts in `e2e/perf/`
give numbers that can be compared between two builds. They run the built app the way the smoke
suite does, on a throwaway profile under `out-smoke/perf/`, and they are not part of any check.

```sh
npm run build
node e2e/perf/chat-stream.mjs            # 40 exchanges in the thread, a reply in 300 pieces
node e2e/perf/chat-stream.mjs 150 300    # a longer thread
```

`chat-stream.mjs` fills a conversation, opens it, and streams one reply into it. It prints the
time Chromium spent in the window while the reply arrived (`scriptMs`, `layoutMs`, `styleMs`) and
the tasks that ran longer than 50 ms. Run it on the build before your change and on the build
after it, on the same machine, and compare `scriptMs`. On an 8 GB Apple Silicon laptop:

| Thread | Script time, whole thread rendered per batch | Script time, one message rendered per batch |
| --- | --- | --- |
| 82 messages | 630 ms | 71 ms |
| 302 messages | 1,911 ms | 105 ms |

```sh
node e2e/perf/store-renders.mjs          # 20 changes to one field of the data store, per view
```

`store-renders.mjs` opens a few views and, on each, renames a conversation 20 times. Every rename
sets one field of the window's data store. It prints how many components React rendered per
change, counted by the hook React's developer tools use. A view that does not show conversations
should print 0. On views with little data in them:

| View | Components rendered per change, whole store subscribed | With named fields |
| --- | --- | --- |
| Inbox, PRs, On-call | 6 to 7 | 0 |
| Usage | 24 | 0 |
| Settings › Accounts | 20 | 0 |
| Settings › Autonomy, Repos | 8 | 0 |
| Chat, which lists conversations | 12 | 11 |

Its last two lines are the same 20 changes made while the window is closed, and what opening the
window again costs:

| | Hidden window is sent every push | Hidden window is sent nothing |
| --- | --- | --- |
| Window closed: pushes received, renders | 20, 20 (11 components each) | 0, 0 |
| Window opened again: pushes received, renders | 0, 0 | 1, 1 |

```sh
node e2e/perf/startup.mjs                # 7 launches; time from process start to a painted window
```

`startup.mjs` starts the app, waits for its window to paint, quits, and prints the median over the
launches of the time since the process started. It starts the app directly, because Playwright
holds an app back until it has attached. On an M1 with 8 GB, with a profile that has no accounts:

| Time since the process started | SDKs loaded at startup, window made last | SDKs loaded on first use, window made first |
| --- | --- | --- |
| The main bundle has been evaluated | 263 ms | 153 ms |
| The window has been made | 480 ms | 275 ms |
| Its page has started to load | 496 ms | 285 ms |
| Its page has painted | 656 ms | 513 ms |

The first two rows are not printed by the script; they came from timestamps added to the built
bundle by hand.

## Environment variables

Brian reads the variables below. Those marked "test builds" are ignored unless `BRIAN_TEST=1`, so
they cannot redirect a normal run, and they are not in a release build at all (see
[Release builds](#release-builds)). A new test switch must follow the same rule: read it with
`testEnv('BRIAN_…')` or guard it with `testing()`, both in `src/main/platform/testMode.ts`, and
never from `process.env` directly. `test/testMode.test.ts` fails on a switch read anywhere else.

| Variable | When read | Effect |
| --- | --- | --- |
| `BRIAN_USER_DATA` | Always | Use this folder as the data folder instead of `~/Library/Application Support/Brian/`. |
| `BRIAN_TEST` | Builds from source | `1` marks a test build: enables the switches below and the `__harnessTest` hooks, and turns off the brain's background work and repository discovery unless asked for. |
| `BRIAN_ONBOARDING` | Test builds | `skip` keeps the setup wizard from opening by itself. |
| `BRIAN_BRAIN_BACKGROUND` | Test builds | `1` runs the brain's background work (digests, episodic notes, briefs) as a normal build would. |
| `BRIAN_REPO_DISCOVERY` | Test builds | `1` allows repository discovery, which scans the real home folder for clones. |
| `BRIAN_OAUTH_AUTOAPPROVE` | Test builds | `1` follows an MCP server's OAuth redirect directly instead of opening the browser. |
| `BRIAN_CI_POLL_MS` | Test builds | How often a pipeline's CI-watch stage polls, in milliseconds. |
| `BRIAN_OPSGENIE_URL`, `BRIAN_ATLASSIAN_URL`, `BRIAN_ROOTLY_URL` | Test builds | Base URL for each on-call provider. |
| `BRIAN_NEWRELIC_URL` | Test builds | The NerdGraph endpoint. |
| `BRIAN_AWS_BIN` | Test builds | Path to use for the `aws` command-line tool. |
| `BRIAN_NO_RELAUNCH` | Test builds | `1` makes a full reset exit without relaunching, because Playwright cannot follow a relaunch. |
| `BRIAN_GH_BIN` | Test builds | Path to use for `gh`. |
| `BRIAN_CLAUDE_BIN` | Test builds | Path to use for Claude Code (`claude`). |
| `BRIAN_PRICES_BUNDLE` | Test builds | Path to a price table to use instead of the shipped one. |
| `BRIAN_MCP_TOKEN` | Internal | Set by Brian in a Codex run's environment: that turn's token for Brian's MCP server. Brian does not read it. |

Read by the suite, not by the app: `BRIAN_FAKE_GH_STATE` (the fake `gh`'s state file), and
`BRIAN_SMOKE_GH_TEAM` and `BRIAN_SMOKE_GH_TEAMMATE` (the `--github` mode).

### Release builds

`npm run dist` builds with `BRIAN_RELEASE=1`. That sets the compile-time constant
`__BRIAN_RELEASE__`, which makes `testing()` and `testEnv()` constant, so the bundler drops the
test hooks, every switch above marked "test builds" and the development page address
(`ELECTRON_RENDERER_URL`) from the built files. `scripts/check-release.mjs` then reads `out/` and
stops the packaging if a `BRIAN_*` name other than `BRIAN_USER_DATA` and `BRIAN_MCP_TOKEN`,
`__harnessTest` or `ELECTRON_RENDERER_URL` is still there.

A release build therefore cannot run the smoke suite, and neither can any app packaged with the
fuses in `electron-builder.yml`: Playwright drives the main process through `--inspect`, which
the fuses turn off. To run the suite against a packaged app with `--app`, package a normal build
with that one fuse left on:

```sh
npm run build
npx electron-builder --mac --dir -c.directories.output=dist-test -c.electronFuses.enableNodeCliInspectArguments=true
npm run smoke -- --app dist-test/mac-arm64/Brian.app/Contents/MacOS/Brian
```

Do not install or share that build. `test/packaging.test.ts` pins the fuses, the hardened runtime
and the entitlements; `npx @electron/fuses read --app <Brian.app>` shows what a built app has.
