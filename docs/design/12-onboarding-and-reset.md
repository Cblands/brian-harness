# Phase 1.7 brief (2026-10-15) — onboarding and full reset

_Written 2026-10-15._

Build before Phase 6. Mostly rearranges what exists into a guided first run, and adds a
safe way to wipe Brian. Nothing here changes autonomy defaults (everything stays Observe).

## What exists to build on
- First-run gate `firstRunPending()` (no `first_run_choice` setting and no accounts) and
  `SetupCard` (Observe vs import choice, CLI detection, links to Settings). Config
  export/import (`configTransfer.ts`, includes autonomy levels). Team picker and stars
  (GitHub settings), On-call connection settings with Test query, AWS profile detection
  (`~/.aws/config`), New Relic key, quiet hours, cheap tier, Metrics `track()`.
- Data folder: `app.getPath('userData')` (`HARNESS_USER_DATA` override), containing
  `harness.db`, `cli-work/`, `claude-accounts/`, `codex-accounts/`, attachments, worktrees.
  Secrets are ciphertext rows in the database (safeStorage), so deleting the database
  removes them; nothing of Brian's lives in the Keychain by name.

## 1.7.1 Onboarding wizard
- Route `view: 'onboarding'`, full-window, left rail with step list and a progress marker;
  main pane one decision per step; footer **Back · Skip for now · Continue**, and
  **Finish setup** always available (top right). Each step has a collapsed "Why this
  matters" line and a **Test** button where a connection is made; a failed test never blocks.
- State: `settings.onboarding_json = { startedAt, step, done: {stepId: 'done'|'skipped'},
  finishedAt }`. Quitting mid-way resumes at the saved step. Opens automatically when
  `firstRunPending()`; **Settings › General › Run setup again** reopens it with current
  values prefilled (steps already configured show "Connected" and can be skipped past).
- Steps (ids in parentheses):
  1. **Welcome** (`welcome`): three lines on what Brian does; "everything stays on this
     Mac; credentials are encrypted; Brian does nothing on its own until you raise a dial".
  2. **Fresh or import** (`start`): the existing Observe / import choice, moved here.
  3. **Connect a model** (`model`): detect `claude`, `codex`, `gh` via `shellEnv`;
     cards: *Use my Claude Code login* (creates a CLI account pointing at the CLI default
     in one click), *Use my Codex login*, *Add an API key* (provider picker incl. custom),
     *Install Claude Code / Codex* (copyable commands, re-detect button). **Test**: one
     cheap-tier turn "Reply with OK" showing the model, account and cost; errors shown in
     plain words (reuse `errorHints`).
  4. **Second account** (`failover`): optional; explains failover in one sentence.
  5. **GitHub** (`github`): `gh auth status` detection with login instructions; team
     picker; star teammates; choose owners; "Include bot PRs" off. Test = one PR search.
  6. **On-call** (`oncall`): provider choice Rootly / Jira Service Management / OpsGenie /
     Skip; key, username/email, region; Test query; "Act only while I'm on call" explained.
  7. **Logs** (`logs`): AWS profiles from `~/.aws/config` as checkboxes with label and
     region; `aws sso login` button per profile if expired; New Relic key + account ids
     optional; Test = `sts get-caller-identity` / one NRQL.
  8. **Autonomy** (`autonomy`): the dial explained with one worked example
     (`github.pr_review_post`: Observe → Propose → Act with approval → Act and report);
     everything stays Observe; a short list of "kinds people raise first" with a confirm
     each. Links to Settings › Autonomy.
  9. **Notifications** (`notify`): quiet hours, banners for attention only, tray count.
  10. **Done** (`done`): checklist of connected / skipped with "set up later" links; CTA
     opens the Inbox. Sets `first_run_choice` if unset and `onboarding_json.finishedAt`.
- Metrics: `onboarding_step` (meta: step, outcome done|skipped|test_ok|test_failed),
  `onboarding_finished` (meta: connected list, elapsed). Metrics › Inbox panel gains an
  Onboarding tile when any events exist.
- The old `SetupCard` becomes a one-line banner in the Inbox ("Setup is N of 10 steps
  done — Continue") until `finishedAt` is set, then disappears.

## 1.7.2 Reset and lighter clears (Settings › General › Danger zone)
- **Reset Brian completely**, two steps:
  1. Dialog "This deletes everything Brian stores on this Mac" with two explicit lists:
     *Deleted*: database (chats, PRs, alerts, brain, metrics, audit log), stored API keys
     and tokens, isolated Claude Code / Codex logins created by Brian (their config dirs),
     attachments, worktrees and clones in the data folder, all settings. *Not touched*:
     anything on GitHub / Rootly / OpsGenie / Jira / Slack, your own `~/.claude` and
     `~/.codex` logins, repos outside the data folder. Buttons: **Export config first**
     (runs the existing export), Cancel, **Continue**.
  2. Dialog: type `RESET` to match; **Reset and restart** enabled only when the text
     matches **and** 5 s have elapsed (visible countdown). Cancel always available.
- Execution: write `<userData>/.reset-requested` containing a nonce and the folder path,
  then `app.relaunch(); app.exit()`. On startup, before opening the database: if the marker
  exists and its path equals the current `userData`, close nothing, remove every entry in
  the folder except the marker, then the marker, log one line to stderr, and continue into a
  fresh database and the onboarding wizard. Refuse (and delete the marker) if the path
  doesn't match or `userData` is outside `appData` and not `HARNESS_USER_DATA` (never wipe
  an arbitrary directory). Kill running CLI subprocesses first (`procs.ts`).
- Lighter clears, each with a single typed-word confirm (`CLEAR`) and an "Export first"
  link where it applies: **Forget all credentials** (secrets, mcp_secrets, on-call keys;
  accounts remain as "needs credentials"), **Clear the brain** (notes, embeddings, digests,
  profile suggestions; profile text kept), **Clear chat history** (conversations and
  messages; usage events kept, PR/alert links set null), **Clear metrics and audit log**.
  Each runs in a transaction, re-indexes FTS, and writes an `audit_log` row
  (`actor=user, integration=brian, task_kind=brian.clear_<what>`) except the full reset.
- A reset or clear is never reachable from the tray popover, agents, tools, or IPC calls
  other than the Settings page; the IPC handler requires the typed confirmation string.

## 1.7.3 Docs and packaging
- README Install section rewritten around the wizard (three steps); screenshots not
  required. CHANGELOG entry. `scripts/smoke.mjs` gains `--onboarding`: drives the wizard
  against the fakes, skips two steps, finishes, checks the banner disappears; and
  `--reset`: requests a reset in an isolated profile, relaunches, asserts the folder
  contains only a fresh database and the wizard opens.

## Verify
- Fresh profile (`HARNESS_USER_DATA=$(mktemp -d)`): wizard opens; Skip on every step →
  Done; Inbox shows the setup banner; "Run setup again" reopens at step 1 with nothing lost.
- Quit at step 5 → relaunch resumes at step 5. Model Test on a fake provider shows cost
  and model; GitHub Test with `gh` logged out shows instructions, not an error wall.
- Reset: Continue disabled until `RESET` typed and 5 s passed; after restart the folder
  holds only a new `harness.db` (+ WAL files) and the wizard is open; isolated CLI config
  dirs are gone; `~/.claude` untouched. A marker with a foreign path is ignored and deleted.
- Each lighter clear removes only what its list says (tests per clear); portability test,
  typecheck, tests and smokes pass; `npm run dist` builds.
