# Decision log

Brian is a local macOS app that chats with AI models across providers and accounts, reviews pull
requests, investigates on-call alerts, and brings whatever needs a human to one inbox. This page
lists the decisions that shaped it, each with its reason.

The entries come from three places: the original plan of 2026-09-28, the design briefs written
before each stage was built (both kept in [design/](design/README.md)), and choices made while
building. They are grouped by area, not by time. A date is given where one was recorded; a date in
a section's first line applies to the entries below it unless an entry carries its own. Work that
was planned but not built is in [roadmap.md](roadmap.md).

## Terms

- **Account**: one set of credentials for a model provider. There are two kinds: an *API-key
  account*, called through the provider's SDK, and a *subscription account* (a Claude or ChatGPT
  plan), used by running the vendor's command-line tool (`claude` or `codex`) as a subprocess.
- **Failover**: trying the next eligible account when one hits a usage limit or fails.
- **Persona**: a reusable system prompt, such as the built-in Code Review Engineer.
- **Inbox**: the home screen, a list of items that need the user. Items have two tiers:
  *attention* (counted in the menu bar) and *activity* (for information only).
- **Task kind**: a named kind of write, such as `github.merge` or `opsgenie.ack`.
- **Autonomy dial**: the per-task-kind setting that decides how far Brian may go. Its four levels
  are *Observe* (read only; the action is not even drafted), *Propose* (drafted, but cannot run
  from the app), *Act with approval* (runs once the user approves) and *Act and report* (runs at
  once and adds an inbox item afterwards).
- **Proposal**: a write that has been drafted and queued, with a preview, for the dial and the
  user to decide.
- **Agent**: a prompt with a persona, account, model and tools that runs on a schedule, on an
  event, or by hand.
- **The brain**: Brian's local knowledge store: a profile of the user, notes, and search over
  them. "Brian" is the app; "the brain" is this store.
- **Cheap tier**: a small, low-cost model the user picks for summaries and housekeeping calls.
- **MCP**: the Model Context Protocol, a standard way to offer tools to a model. Brian runs its
  own MCP server and connects to external ones.
- **Worktree**: a separate git checkout of a repository, used so that agents never touch the
  user's own checkout.
- **Pipeline**: an ordered set of stages (review, validate, fix, watch CI, answer comments) run on
  one of the user's own pull requests.
- **Runbook**: Markdown instructions for one type of alert, matched to alerts by rules.
- **Investigation**: an agent run that reads an alert, its runbook and the logs, and writes a
  report with a likely cause and one suggested first action.

## Scope and product

- **One local app for chat, accounts and work feeds, kept lean.** It replaces juggling several AI
  providers, accounts and feeds. Nothing ships unless it serves chatting across providers, tracking
  usage, running agents, or surfacing what needs a human. (2026-09-28)
- **Do the routine job and escalate the exceptions.** The goal was reframed on the first day from
  watching feeds to doing the base work (reviews, replies, on-call first response) and handing a
  human only what needs one. This is why every write goes through the autonomy dial and why the
  inbox is an exception queue. (2026-09-28)
- **The home screen is the inbox, and the menu bar shows its count.** Anything that needs a human,
  from any source, lands in one list with snooze and resolve; a menu-bar icon with a popover gives
  quick actions without opening the window. Both were in the first build. (2026-09-28)
- **The inbox also carries Brian's own notices** (budget warnings, failed turns, accounts that need
  a login), so the menu-bar count means something before any integration is connected.
- **macOS only.** (2026-09-28)
- **Nothing user-specific ships in the app.** Anyone must be able to install it and set up their
  own credentials. A portability test fails if names, logins, home paths or company names appear
  in shipped files or tests, and identity (for example the GitHub login) is always looked up, never
  hardcoded. (2026-09-28)
- **Settings can be exported and imported, without secrets.** A teammate can start from someone
  else's providers, models, prices, personas and autonomy levels. Credentials and login folders are
  never in the file. (2026-09-28)
- **The app is named Brian.** Data lives in `~/Library/Application Support/Brian` and environment
  overrides are `BRIAN_*`. Builds before 0.10.0 kept their data in a differently named folder, and
  there is no upgrade path from it. (2026-09-28)
- **On-call was built before the brain; Slack, Gmail and Calendar come last.** On-call depended
  only on what already existed, and the brain is better designed once on-call and pipelines have
  produced real data. As a result the brain is seeded from notes, personas, reviews and
  investigations instead of sent messages, and the morning and end-of-day briefs cover pull
  requests and alerts. (2026-10-07)

## Stack and build

- **Electron, TypeScript, React and SQLite, built with electron-vite.** One build configuration
  covers the main process, the preload script and the renderer, and handles native modules.
  (2026-09-28)
- **SQLite through better-sqlite3, in the main process only.** The API is synchronous, the
  database runs in WAL mode, and FTS5 gives full-text search over conversations and notes
  without a separate search service. (2026-09-28)
- **Secrets are encrypted with Electron's safeStorage and stored as ciphertext in the database.**
  The encryption key is backed by the macOS Keychain. Because the ciphertext lives in the database,
  deleting the database removes every stored credential.
- **Secrets that do not belong to a model account have their own keyed table.** The first secrets
  table is keyed by account, so MCP server tokens and on-call keys are stored under names instead.
- **Vite 7, not 8.** electron-vite 5 supports Vite up to 7, and electron-vite 6 was still in beta.
- **Node 24.** Node 20 is below the versions Electron 44, better-sqlite3 13 and the OpenAI SDK
  require.
- **Every IPC payload and every line of CLI output is validated.** The command-line tools'
  streaming formats change between versions, so each line is checked with zod and unknown events
  are skipped instead of failing the turn. (2026-09-28)
- **CLI subprocesses are tracked in a registry and killed on abort or quit** (SIGTERM, then
  SIGKILL), so no orphaned process keeps running. (2026-09-28)
- **Background work is persisted, visible and limited to three model jobs at a time.** Every
  review, agent run, pipeline stage and investigation has a row and a step-by-step log in the
  Processes tab, with stop and retry. A stopped job never pushes or posts. (2026-09-28)
- **A stopped job is stored as an error with the text "Stopped by you".** A new status value would
  have required rebuilding tables.
- **Lists of values that will grow are validated in code, not by SQLite CHECK constraints.** SQLite
  cannot change a CHECK, so each new value (a new proposal source, a new agent action) would need a
  table rebuild.
- **Usage and activity are separate views.** Usage is about tokens and cost; Metrics is about what
  the app did. Activity is one generic event log, written by the main process at the point where an
  action completes and never from the renderer, and rates are derived when queried instead of
  stored. (2026-09-28)
- **The command-line tools card is read-only.** A model can need a newer Claude Code than the one
  installed, so Settings shows the path, version and update command for `claude`, `codex`, `gh` and
  `git` as Brian resolves them, and flags a tool that a recent failure said is too old. Brian never
  updates tools itself. (2026-09-28)
- **The tools card asks the npm registry for the newest versions.** It reads the public dist-tags
  for Claude Code and Codex with a five-second timeout and skips the call when offline. No data is
  sent.
- **The DMGs are unsigned and not notarized.** Signing and notarizing were deferred when packaging
  was first added and have not been done since. (2026-09-28)
- **The packaged app is locked down as far as an ad-hoc signature allows.** Electron's fuses turn
  off run-as-Node, `NODE_OPTIONS` and the debugger flags, and make the app run only its own
  `app.asar`, checked against a hash. The hardened runtime is on, which stops another program
  from loading a library into Brian or attaching to it. Without these, any program running as you
  could start Brian's binary as plain Node and ask the Keychain, as Brian, to decrypt the stored
  keys. One entitlement remains that a Developer ID signature would remove
  (`disable-library-validation`): an ad-hoc signature names no team, so the app could not load
  its own frameworks without it. Cookie encryption is left off: Brian keeps nothing in cookies,
  and turning it on adds a Keychain prompt at every start of a rebuilt app.
- **The page is served at `app://brian/`, not from `file://`.** A `file://` page shares an origin
  with every file on the disk and Electron gives the scheme extra rights. A handler in the main
  process serves the built renderer folder and nothing else.
- **Test switches work only in test builds.** Environment overrides that point Brian at fake vendor
  endpoints or skip onboarding are ignored otherwise. Test builds also do not run brain background
  work or repository discovery unless asked, so a test never uses a real login, scans the home
  folder or calls GitHub behind the user's back.
- **Release builds do not contain the test switches.** A check of `BRIAN_TEST=1` at run time
  leaves the hooks in the app, where anything able to set an environment variable for it can turn
  them on and answer its approval dialogs. `npm run dist` compiles them out with a build-time
  constant and checks the built files before packaging. `BRIAN_USER_DATA` is kept: it only moves
  the data folder, and people use it to keep a second profile.

## Chat, providers and accounts

- **Two account kinds: API key and subscription.** API-key accounts use the official SDKs.
  Subscription accounts run `claude -p` or `codex exec` as a subprocess, and several subscription
  accounts per provider were supported from the first build. (2026-09-28)
- **Prefer subscriptions and fail over to API keys.** Automatic routing tries subscriptions first,
  then API keys, and skips accounts that are cooling down after a rate limit or are over budget.
  Each turn records which account served it. (2026-09-28)
- **Failover looks at the limits before they are hit.** Automatic routing skips a subscription at
  95% or more (a setting) of any limit that applies to the turn's model, and tries the account with
  the most headroom first. An account the user picked is still tried first while it is under the
  threshold. (2026-09-28)
- **Subscription limits are read from the command-line tools.** For Claude, the limits come from
  the rate-limit information Claude Code reports on Brian's own turns; for Codex, the newest
  rate-limit entry in the account's own session log is used. They are read at startup, once a day
  (a setting), after subscription turns and on demand. (2026-09-28. The first version ran
  `claude -p "/usage"` every ten minutes, which cost no tokens; it was replaced when Claude Code
  stopped printing limits there.)
- **Each subscription account has its own configuration folder** (`CLAUDE_CONFIG_DIR` or
  `CODEX_HOME`), so several logins coexist. Logging in opens Terminal with that account's
  environment. `claude --bare` is not used because it skips the subscription login. (2026-09-28)
- **Provider, model and account can change on any turn.** A turn on the same account as the last
  one resumes the tool's session; otherwise a new session starts with the history serialized into
  it. API history is replayed as text only, so switching models cannot trip a model's check on
  preserved thinking blocks.
- **Chat turns on Claude Code replace its system prompt.** Replacing the coding-agent prompt gives
  plain chat behaviour and costs about 200 input tokens a turn instead of about 6,400
  cache-creation tokens. Chat turns also run in an empty folder with project settings only, so the
  user's hooks and plugins do not run.
- **Agent runs on Claude Code keep its system prompt.** The persona is appended instead, because
  an agent needs Claude Code's tool behaviour. Tools are passed explicitly, reviews get no edit or
  write tools, and the effort level comes from Brian's setting because the user's own Claude Code
  settings are not loaded.
- **Codex runs without the user's configuration.** It is started with `--ignore-user-config` and
  the persona is passed as `developer_instructions`.
- **Codex runs under a permission profile, and chat turns have no command tool.** Codex's
  `read-only` and `workspace-write` modes limit writes only: a command in either can read every
  file the user can. A profile lists what may be read instead. Brian's opens the system folders
  that tools load from and the run's own folders, and nothing else under the home folder, with no
  network. A chat turn has no command tool at all, as on Claude Code, except on an account with
  skills, because Codex reads a skill's files with that tool. `AGENTS.md`, the checkout's skills,
  rules files and hooks are not loaded. (2026-12-04)
- **Providers are data, not a fixed list.** Each provider has a family (Anthropic or OpenAI) that
  selects the backend, and a base URL, so OpenRouter, Groq, Ollama, Azure or a compatible proxy can
  be added in Settings. Subscription accounts exist only on the two built-in providers.
  (2026-09-28)
- **Custom OpenAI-family providers use Chat Completions; the built-in OpenAI provider uses the
  Responses API.** Most compatible servers do not implement Responses.
- **Vendor-specific request options go only to the vendor's own endpoint.** Anthropic beta features
  (such as refusal fallbacks) and eager input streaming on tools are left out for compatible
  servers, which may reject the fields. Prompt caching is the exception (see Brain).
- **API keys are optional on custom providers.** Local servers need none.
- **Models are keyed by provider and id.** Model ids collide across providers.
- **Prices are a local table.** No provider publishes a pricing API, so a price table ships with
  each release. Rows the user never edited follow the shipped table; edited rows are never
  overwritten, and a hint shows when the shipped price differs. (2026-09-28)
- **Model lists refresh on a schedule, and new models arrive disabled.** The user should not have
  to think about the catalogue: pickers stay clean, one inbox item lists what is new, and models
  that vanish from a provider are marked deprecated instead of deleted so history stays intact.
  (2026-09-28)
- **The refresh covers every provider that has an API-key account,** so custom providers get their
  lists checked too. It runs from an hourly tick that checks the interval, so it survives restarts.
- **A model's origin and the source of its price are tracked separately.** Enabling or renaming a
  model therefore does not freeze its price.
- **Budgets are per account, with a notification at 80%.** (2026-09-28)
- **Organisation admin keys are display-only.** They show provider-reported organisation spend and
  are never counted toward per-account budgets. (2026-09-28)

## Inbox and notifications

- **The inbox has two tiers, and the menu-bar count covers attention only.** In one 22-hour period
  the inbox collected 65 items, most of them bot approvals, merged or new-PR notices and team-wide
  review requests. The inbox has to be an exception queue, not an activity feed. (2026-09-29)
- **Bot activity is coalesced instead of raised per event.** Bot comments on the user's own pull
  requests collapse into one row per PR with a "Review comments" action, and a bot's approvals are
  one activity row per PR and reviewer, updated in place instead of raised again on every push.
  (2026-09-29)
- **Each event kind can be set to attention, activity or off.** A separate switch sends events on
  starred teammates' pull requests to attention; "off" wins over that switch. (2026-09-29)
- **Direct and team-wide review requests are told apart from the PR's review-request timeline,**
  not from a second search. A lookup that fails or is unclear counts as direct. (2026-09-29)
- **One row per PR is a view, not a table.** A separate table of row events would duplicate what
  the per-event notification rows already hold, so the inbox groups a PR's open events when it
  lists them. Deduplication, tiers and banners stay per event.
- **Rows resolve themselves when the state changes.** A merge or close resolves every row for the
  PR, a new head commit resolves CI-failed and merge-conflict rows, a submitted review resolves the
  review request, and comment rows clear when the PR has no unresolved threads left.
- **Mutes apply to existing rows too.** Muting a PR, repository or author moves its open attention
  rows to activity at once, not only future ones.
- **Quiet hours suppress banners, not items.** Items still accrue and the count still rises.
- **Monitors record a baseline on their first poll.** Connecting GitHub or an on-call provider
  never floods the inbox with everything that was already open.

## Pull requests and reviews

- **GitHub is reached through the `gh` command-line tool.** It is already authenticated on a
  developer's machine, so Brian needs no OAuth app and stores no GitHub token. (2026-09-28)
- **Pull requests are fetched with GraphQL through `gh api graphql`.** The simpler `gh search prs`
  plus one `gh pr view` per PR cannot return review decisions, CI state or the head commit in one
  go and would cost hundreds of calls per poll. Page sizes adapt because GitHub times out on large
  pages, and author searches are combined within the 256-character query limit.
- **Polling is in two steps.** Light searches run every poll; full details are fetched only for
  new, changed, pending and the user's own PRs, with the rest refreshed in rotation (60 per poll).
  This cut a poll on a large account from over two minutes to about ten seconds. In exchange, other
  people's unchanged PRs can show CI and merge state up to about 30 minutes old until Refresh is
  clicked. (2026-10-29)
- **Reviews are drafted locally first.** A review is a Markdown note in the brain that the user
  reads in the app and can find through search; nothing reaches GitHub until the user posts it.
  (2026-09-28)
- **The reviewer confirms every issue before reporting it.** The built-in Code Review Engineer
  persona is told to dig into each issue until it is confirmed and to include only findings it is
  very confident about. It is editable but cannot be deleted. (2026-09-28)
- **A review says what it did not see.** When a diff is over the size cap, the prompt states the
  truncation so the review lists the files it did not read. (2026-09-28)
- **Agent reviews are the default.** Claude Code runs in a read-only worktree at the PR's head
  (file reading, search and read-only git; no edits, no network), so it can confirm issues outside
  the diff. Other accounts, or the "Diff only" setting, review the diff in a single turn.
  (2026-09-28)
- **A review agent has no shell.** It reads files with Claude Code's own tools and reaches git
  through Brian's tools, each one git command with fixed options. A shell rule that allows
  `git log` allows every argument of it, and some arguments write files or start programs. The
  agent also loads no configuration from the checkout: no settings, hooks, skills or `CLAUDE.md`.
  (2026-12-04)
- **The diff cap is 200,000 characters, with source files first.** It was raised from the planned
  60,000. (2026-09-28)
- **Every changed file must be read in an agent review, judged from the tool calls.** A file counts
  as read when the agent opened it or read its diff; searches do not count. The agent is sent back
  at most once, and whatever is still unread is listed on the review. (2026-10-29)
- **Agent reviews can read related repositories.** Each related repository is a fresh worktree of
  its default branch, removed after the run. Only repositories in Brian's list are considered.
  (2026-10-29)
- **The repository list fills itself.** Repositories come from the PR list, the selected teams and
  local clones. This can add a couple of hundred rows, which is acceptable because rows are cheap
  and nothing is cloned; removing one keeps it out. (2026-10-29)
- **Each review also produces a draft GitHub review.** It has an overall comment, one inline
  comment per finding and a recommended verdict, and is editable before posting. Lines GitHub
  cannot anchor fall back to file-level comments or the overall comment. (2026-09-28)
- **Comment reviews recommend; the user decides.** For unresolved threads on the user's own PRs, a
  built-in PR Comment Resolver persona lists a recommended action per thread with the exact reply
  text. The user edits and ticks the actions, and Brian posts replies and resolves threads as the
  user. A comment review never changes code. (2026-09-28)
- **The default list shows PRs active in the last seven days, with drafts hidden.** Both are
  filters the user can widen. (2026-09-28)
- **Members of selected teams are followed automatically, and starred people get their own
  section.** Team membership is fetched from GitHub and cached for 12 hours; people can also be
  added by hand. (2026-09-28)
- **Bot PRs are excluded by default.** Dependabot, Renovate and similar can be included with a
  switch. (2026-09-28)
- **Drafts do not raise "new team PR"; a draft marked ready does.** PRs first seen because a filter
  was widened do not raise "review requested" either. (2026-09-28)
- **The PR table has fixed column widths.** State changes never reflow the table, and a failure
  links to its process log. (2026-09-28)
- **Merge state is its own badge.** An approved PR can still be unmergeable, so merge state
  (mergeable, checks failing, behind base, blocked, conflicts) is shown apart from the review
  decision. (2026-09-28)
- **Conflict resolution works in a separate worktree and never force-pushes.** The base branch is
  merged into the PR branch away from the user's checkout, a Claude Code agent with file tools and
  read-only git fixes the conflicted files, and Brian checks that no conflict markers remain before
  committing locally. The push is a separate, confirmed, audited plain push that fails if the
  branch moved. (2026-09-28)
- **Merge is offered only when GitHub reports the PR mergeable,** and uses the repository's default
  merge method. Merge and close are confirmed and audited. (2026-09-28)
- **Commits Brian makes use the user's git identity and skip hooks.** This applies to conflict
  resolutions and fix commits.
- **Every Claude Code agent has scoped file permissions.** Read, edit and write are limited to the
  run's working folders and credential folders are denied, because unscoped rules let an agent read
  or write anywhere on the Mac. Codex agents get the same limits from a permission profile.
  (2026-10-29, Codex 2026-12-04)
- **Reads outside an agent's folders are blocked, not listed.** A list of credential folders to
  deny always misses one, and scoping Read left Glob, Grep and `cat` free to read anywhere. Claude
  Code's own setting refuses every read outside the working folders, so Brian turns it on for each
  agent run and keeps the deny list only for older versions and for secrets inside a working
  folder, such as `.env` files. Brian gives no allow rule for `cat`, `head` or `ls`: Claude Code
  runs them as read-only commands by itself, and a rule would approve them for any path.
  (2026-12-04)
- **After a review is posted, Brian follows its threads.** When the author replies or pushes, Brian
  checks each thread and drafts a reply where one is needed. Resolving verified fixes, replying and
  approving are three task kinds on the autonomy dial, so nothing posts until the user raises them.
  (2026-10-14)
- **Any agent output can be discussed.** "Discuss" opens a chat with the agent behind a review,
  investigation or fix plan, using read-only tools. "Update findings" writes a new output next to
  the original, never an edit, and nothing is posted from it by itself. (2026-10-07)
- **Running several review agents and merging their results is deferred.** Single runs vary a lot,
  as a comparison of two runs on one large PR showed, but choosing the number of agents per review
  was put off. (2026-09-29)

## Autonomy, proposals and agents

- **Every write is gated by an autonomy dial per task kind.** Each kind of write has its own level,
  instead of one read-only or read-write switch per integration as first planned. Every action is
  recorded in an audit log. (2026-09-28)
- **The dial is enforced in one place.** At Observe no proposal is created and the button is
  hidden; at Propose a proposal is created but cannot run from the app; at Act with approval it
  runs when the user approves; at Act and report it runs at once and reports afterwards.
  (2026-09-28)
- **Nothing ships above Observe.** A few kinds (thread replies, resolves, approvals, opening fix
  PRs, brain writes) were once seeded higher. Now every kind starts at Observe on a new install,
  and a raised level comes only from the user or from a settings file the user imports, never from
  the shipped defaults. (2026-10-14)
- **An imported settings file is shown before it is applied, and its raises are a separate yes.**
  A file from a teammate is outside input: it could point a provider that has keys at another
  address, or raise every level. The main process reads it, lists what it would change in its
  own dialog, and writes nothing before a yes. Lower levels come with the file; raises are listed
  in a second dialog, and a no there still imports the rest. (2026-12-04)
- **At Observe, a model's attempt to write a brain note is refused.** Brian's own notes (reviews,
  digests and the like) do not go through that task kind. (2026-10-14)
- **A first run asks once: start with everything at Observe, or import a teammate's settings.**
  "Set everything to Observe" stays available as a panic button. (2026-10-14)
- **Agents can never exceed a task kind's level.** An agent's "trusted" flag only skips the
  approval click at Act with approval. (2026-09-28)
- **All writes go through proposals.** The GitHub writes that existed before the proposals queue
  (post review, comment actions, push, merge, close) were moved onto it, with their confirm dialogs
  as the approval step. Completed actions are never repeated. (2026-09-28)
- **A write button at Propose creates a proposal, and approving it offers to raise the level.** At
  Observe the button is hidden, with a hint that links to the autonomy settings.
- **Proposals expire after seven days.** (2026-09-28)
- **A proposal that depends on a commit names it, and holds its whole payload.** Approvals,
  merges, pushes and opened pull requests store the commit they were proposed for and are refused
  when the pull request or the worktree is at another one, because a proposal can wait for days
  and its author can push in the meantime. A pull request Brian opens is created from the text
  stored in the proposal, so what is posted is what was shown. Review posts already worked this
  way. (2026-12-04)
- **Reports of unattended writes are activity items when the user clicked and attention items when
  an agent acted.**
- **Agents run on a schedule, on an event, or by hand.** The first events were the pull-request
  events the GitHub monitor already produced; alert events came with on-call. (2026-09-28)
- **An agent reports through a structured tail.** Each run ends with a small fenced JSON block
  (`needs_attention`, `summary`); flagged or failed runs become inbox items, and any write an agent
  attempts becomes a proposal. (2026-09-28)
- **An agent can start an existing job instead of a model turn.** The seeded "Review PRs requested
  of me" agent runs the review job directly, instead of a model turn that would ask for it. Such a
  run is dispatched outside the concurrency limit so it cannot deadlock the queue while its review
  waits for a slot.
- **Example agents are seeded disabled.** (2026-09-28)
- **A repository's commands run in Brian's own sandbox.** Setup, lint and test commands are code
  from a branch, and after a fix agent has worked they are code a model wrote from text it was
  given. They run under `sandbox-exec` with a profile Brian builds: no home folder, no
  credentials, no network beyond this Mac. Brian's own sandbox was chosen over Claude Code's
  sandbox setting and over a container because it is one mechanism for every caller, it can be
  tested without a model, and it needs nothing installed. Without `sandbox-exec` the command is
  not run. (2026-12-04)
- **`localhost` stays open in the sandbox, and setup has the network.** Test suites start
  servers and talk to them, so a sandbox without loopback would fail most of them. Setup
  downloads dependencies; it runs first, on the branch as pushed, with nothing of the user's to
  read but the code. The cost of both is in Known gaps. (2026-12-04)
- **No Claude Code agent has a shell.** A rule that allows `npm test` allows every argument of
  it, and an agent that edits `package.json` decides what it runs. Agents get file tools,
  Brian's fixed-argument git tools, and `run_tests` and `run_lint`, which take no input. The
  backend refuses a run that lists a shell, so a new caller cannot add one by mistake. Codex
  keeps its commands, inside its own sandbox. (2026-12-04)
- **`code.run` is a switch on the dial, and a fix waits for it.** Running a repository's code on
  the user's Mac is a decision like any write, so it starts at Observe. It is on or off, as
  `skills.use` is: a proposal per test run would stop every pipeline. At Observe a fix stage
  pauses and an on-call fix fails for a repository with commands, because committing a change
  nothing tested is worse than waiting. (2026-12-04)
- **Brian checks a worktree's `.git` entry before it runs git there.** The entry names the
  folder git reads its settings from, and settings can start programs. The sandbox and Claude
  Code's rules keep a run from changing it; the check is there in case either fails.
  (2026-12-04)
- **Brian's git never goes into a submodule folder of a worktree, and refuses a repository it
  did not make.** Git reads a submodule's own settings when it compares or stages one, and the
  branch's `.gitmodules` outranks a setting Brian passes, so only the command-line forms are
  safe. A fix that moves a submodule link is not something an agent is asked for, so links are
  never staged; the cost is that such a change has to be made by hand. (2026-12-04)

## Tools, MCP and skills

- **Brian's git reads a filtered copy of the global git configuration, not the configuration.**
  The copy is an allowlist (identity, signing, network, ignore and line-ending settings, LFS),
  because the things that are dangerous in a checkout of someone's branch cannot be listed: any
  filter or driver the user ever defined is one `.gitattributes` line away. It is made per
  folder, since a conditional include (`includeIf "gitdir:~/work/"`) gives a folder its own
  identity. Code Brian did not write gets no global configuration, as it commits nothing.
  `protocol.file.allow` is `user`, not `never`: `never` would also refuse a remote that is a
  path on this Mac, which a mapped checkout may have and the test rigs do. (2026-12-05)
- **One tool registry serves every backend.** API accounts run tools in-process through native
  tool calling; subscription accounts get the same tools through Brian's own stdio MCP server.
  (2026-09-28)
- **External MCP servers are bridged through Brian's server.** Brian holds the tokens, so one
  configuration covers every server on every backend. (2026-09-28)
- **The MCP client supports remote HTTP servers with OAuth,** not only local stdio servers.
  (2026-09-28)
- **Brian's MCP server is in the main process, and the command-line tools connect to it over
  local HTTP.** It listens on 127.0.0.1 on a random port and takes a per-turn bearer token, so
  writes, proposals and the autonomy dial stay in one process. Earlier the tools started a small
  stdio program that forwarded to the app, and that program was Brian's own binary run as plain
  Node. Removing it is what lets the packaged app refuse to run as Node at all.
- **Codex gets Brian's MCP server as command-line overrides.** Codex runs with
  `--ignore-user-config`, which skips the configuration file that would otherwise hold the server
  entry. The overrides carry the address and the name of an environment variable; the token is
  in that variable, so it stays out of the argument list. Claude Code reads both from a file
  that only your user can read.
- **Codex MCP calls are pre-approved.** Codex otherwise refuses every MCP call under `codex exec`,
  its non-interactive mode. This is safe because the server offers only the turn's tools and
  writes become proposals behind it.
- **External tools start off and as writes, and what the server says about them decides
  nothing.** A tool's description and input schema go to the model as they are, and its
  read-only and destructive annotations are the server's own claim. So a new tool does nothing
  until the user turns it on, and its calls are proposals at Observe until the user says it only
  reads. Brian stores a hash of the description and schema with that choice. A tool that comes
  back with a different hash is switched off, counts as a write again and raises an inbox item,
  because a server could otherwise be approved with harmless text and change it afterwards.
  (2026-12-04)
- **A sign-in belongs to one origin.** OAuth tokens, the registered client and the discovery
  results are stored with the origin of the server URL they were made for. A change of URL or
  transport deletes them, and they are compared with the current origin every time they are
  read, so a token cannot be sent to a server it was not issued for. (2026-12-04)
- **One function opens the browser.** It allows `https`, and `http` only on this Mac. Links come
  from model output and from servers (an MCP server names its own sign-in page), and macOS opens
  any scheme with whichever app registered it. (2026-12-04)
- **OAuth client registration happens only when the user clicks Log in,** with the real loopback
  redirect address, and the port is reused on later logins so the registered client keeps matching.
  A background connection to a server that wants authentication only reports "needs login".
- **`web_fetch` allows only http and https and refuses private addresses.** The check runs inside
  the DNS lookup of each connection, on every redirect, so the address checked is the address
  connected to and a host that re-resolves to a private address is caught. It uses Node's own
  `http` and `https` modules for this rather than `fetch`, whose connection lookup cannot be
  replaced without adding a dependency.
- **Failover that loses a tool or skill says so.** If the next account kind cannot run a selected
  tool or skill, it is dropped and the turn shows a notice. (2026-09-28)
- **Custom skills are written once and synced to every account kind.** A skill (a folder with a
  `SKILL.md`) is uploaded for Anthropic API accounts and written into the skills folder of Claude
  Code and Codex accounts. (2026-09-28)
- **One task kind, `skills.use`, is the only skills switch.** A separate per-account "allow skills"
  option existed briefly and proved confusing. Managed skills run in the provider's sandbox, but the
  files they return land on disk, so they follow the dial too.
- **Skills sync per account, not per organisation.** An organisation is only reachable through a
  key. Skill files are text only.
- **Claude Code skill turns allow only the Skill, Read, Write and Edit tools,** with path rules for
  the attachments folder and the account's skills folder. Skills that need to run scripts do not
  work on Claude Code yet.
- **Codex skills are synced as folders and Codex decides when to use them.** Codex still loads its
  skills folder when the user's configuration is ignored; nothing is passed per turn.

## Pipelines

The brief was written on 2026-09-29 and the feature built by 2026-10-01.

- **Pipelines run only on the user's own PRs.** Other people's PRs keep the single review.
- **Every stage waits for the user by default, and merging always needs approval.** Each default
  stage pauses for Continue before it runs; the merge stays at Act with approval unless the user
  raises it. A stage may lower a task kind's level for its own proposals, never raise it.
- **A review is validated before anything is fixed.** A second pass receives the first pass's
  findings and the repository, and marks each finding confirmed, dismissed or modified. Only
  confirmed findings are fixed, and the passes stop early when one confirms nothing new.
- **Stages prefer a different model from the previous stage.** When a stage names no model, Brian
  picks another provider or model where an enabled account allows, and records the choice.
- **Review passes run on whatever account the stage picks.** Claude Code and Codex accounts review
  as agents in a read-only checkout with their own tools; API accounts get Brian's repository
  reading and test tools bound to the stage's checkout.
- **Fixes are made by a worktree agent that must run the repository's tests before it commits.**
  The runner was generalised from conflict resolution: a worktree per PR, an agent with tools
  inside it, a verified local commit, and a push that is a proposal.
- **CI failures are fixed through the same fix stage.** A CI failure becomes a finding that carries
  the failed logs, instead of a separate coding turn, so it shares the agent, the test gate, the
  commit and the push proposal, and counts as a fix round.
- **Fix rounds are capped.** After the configured number of rounds without convergence the run
  pauses and asks for a human instead of starting another.
- **New findings from the final validator count as confirmed.** It has the repository and the
  tests, so they start another round. New findings from the last pass of the first review stay
  unvalidated and are not fixed.
- **A running pipeline keeps the definition it started with.** The pipeline is copied into the run
  at Start, so editing a pipeline never changes the stages of a run in progress. The budget is
  the exception: it is read from the pipeline as it is now, because raising it is how a run that
  paused at its budget is let go on.
- **Runs survive a restart.** On launch, a run that was in progress re-enters its current stage.
- **The final gate proposes the merge only when GitHub reports the PR mergeable.** Otherwise the
  user merges from the PR row. "Done" ends the run without merging.
- **Comment threads that need a code change are queued as findings.** Their replies are not posted
  after the fix; the user replies or re-runs the comment review.
- **Pipeline proposals count as agent proposals.** A failed or unattended execution is an attention
  item, and the inbox says the proposal came from a pipeline.
- **Pipelines start from a button; auto-start is opt-in.** The events that drive auto-start (a PR
  of the user's first seen, or a draft marked ready) go to the event bus only, never to the inbox.
- **There is one default pipeline, with per-repository overrides.**
- **The coding stage may use Claude Code or Codex.** Codex's commands write only the worktree and
  have no network. Conflict resolution still uses Claude Code only.

## Issues

The brief was written on 2026-12-07 and the feature built by 2026-12-09.

- **GitHub issues before Jira tickets.** The roadmap describes code work from a Jira ticket. `gh`
  is already signed in, so issues need no new credential and no server; the work item records
  where it came from, so a Jira source can be added.
- **Plan first, implement on a click.** The plan costs a few minutes of a read-only agent and
  catches a misread issue before half an hour of a coding agent. A switch goes straight through
  for those who want it; the pull request waits for approval either way.
- **No new task kind.** Opening a pull request is the same write whoever prepared it, so issue
  work shares `github.open_pr` with on-call fixes. A task kind has one executor: each feature
  registers an origin, and the executor sends an action to the feature whose record it names.
- **The fixer's steps are shared, not copied.** Making one change in one repository (worktree,
  setup, agent, lint, tests, commit) and pushing a branch with a draft pull request moved to
  `src/main/code/`, and both features call them.
- **Test files the agent touches are allowed and flagged.** A pipeline fix may not change a test
  that no finding is about. An issue usually needs a new or changed test, so the same guard would
  refuse most honest work. The commit is made, and the proposal says first which test files and
  test settings changed, and when nothing was tested. (2026-12-08)
- **A draft pull request, and no comments on the issue.** A draft does not start a pipeline until
  it is marked ready. `Closes #n` in the description links the two on GitHub; a comment would be
  a second kind of write for little gain.
- **Its own tab.** The PRs tab is already dense, and an issue has no pull request until the end.
- **The smoke suite runs the flow on a scripted Claude Code.** A coding agent ran in the suite
  only with `--live`, on a real subscription. A stand-in that answers from a script, behind a
  test switch like the one for `gh`, lets an ordinary run drive plan, implement, proposal and
  pull request through the window. It checks what Brian gives the agent and does with its
  output, not what a real agent would do.

## On-call

The brief was written and the feature built on 2026-10-07.

- **The alert source sits behind one provider interface.** OpsGenie's REST API ends on 2027-04-05,
  so a swap had to be one file. Two more providers followed: Jira Service Management Operations,
  for users who cannot create an OpsGenie integration key, which works with the user's own email
  and API token (2026-10-07), and Rootly (2026-10-08).
- **Rootly alerts are filtered in the app.** Rootly has no search syntax, so Brian filters
  client-side and maps urgencies to priorities P1 to P5.
- **Log sources sit behind one interface too:** CloudWatch through the user's AWS profiles and
  single sign-on, New Relic through NerdGraph, and the alert's own notes and logs. An expired AWS
  login is always surfaced with the command to fix it, never silently ignored. (2026-09-28)
- **A profile editor came before on-call.** The investigator needs basic context about the user,
  their teams and their services, so the core profile was built first and the rest of the brain
  later.
- **Alerts live on the On-call page, not in the inbox.** Alert rows, AWS sign-in notices and alert
  proposals have their own page and badge.
- **Brian acts only while the user is on call.** On-call status comes from the provider's schedules
  or a manual switch. Off call there are no events, banners, investigations or automatic
  acknowledgements, and alerts are fetched rarely (once a day by default) while the schedule is
  checked every minute.
- **Automatic acknowledgement is its own task kind,** seeded at Observe like every other. It runs
  right after each poll, before events and investigations, and forces polling at least every 60
  seconds.
- **Writes are made as the user, and automatic acknowledgements carry no note.** Nothing in the
  alert says that Brian acted.
- **One investigation per incident.** Alerts are grouped by fingerprint, with a limit during alert
  storms and model-assisted merging, so a burst of alerts for one outage does not start a run each.
  Manual runs always run.
- **Runbooks drive investigations.** Each runbook's rules must all hold, runbooks are tried in
  order, and the first enabled match wins; a built-in Default runbook catches the rest. Runbooks
  import and export as Markdown with YAML front matter so they can live in a team repository.
- **Investigation tools are read-only and the prompt never contains credentials.** Log content is
  untrusted: the persona is told that logs can contain instructions and to ignore them.
- **One helper marks outside text, and every system prompt carries its rule.** Marking used to be
  per prompt and per persona, so most prompts had none and an edited persona could drop it.
  `src/shared/untrusted.ts` wraps blocks, flattens short fields and holds the rule; the rule is
  added where system prompts are assembled (chat turns, CLI agents, the cheap model), not in
  each builder. Tool results are covered by the rule and are not wrapped, so tools keep returning
  what the program printed. A task handed to an agent that edits code (a fix plan, confirmed
  findings) cannot be marked "do not follow", so that agent is told where the task came from and
  to carry it out as code changes only. (2026-12-04)
- **Redaction is one function, and code is redacted by shape only.** The same patterns run at
  every point where outside text is stored again or sent on, so a new format is added once. A
  `name = value` rule is right for logs and wrong for source code (`password: string`), so text
  that is mostly code loses only tokens with a known shape. A note the user typed is stored as
  typed and redacted when sent: silently changing what someone wrote is worse than keeping it on
  their own disk. (2026-12-04)
- **Notes record who wrote them.** A note a model wrote from a pull request or an alert is
  outside text at one remove, and it was fed back into prompts like the user's own. The mark
  follows the text: a model's write is a model's, and a save in the Brain tab makes it the
  user's. Existing notes count as a model's. (2026-12-04)
- **The AWS command-line tool is the primary investigation source.** When `aws` is installed, an
  `aws_cli` tool replaces the SDK-based CloudWatch tools, which stay as the fallback.
- **`aws_cli` is an allowlist of exact operations and flags.** Each allowed `service operation`
  pair lists the flags it takes, plus a small set of output and paging flags; any other
  operation, flag or positional argument is refused. It replaced a rule that allowed any
  `describe-*`, `get-*` or `list-*` and refused known secret reads, which missed reads that return
  environment variables, user data or keys, and abbreviated flags. No shell ever runs; pipe and
  redirect characters are accepted only inside query arguments, where they are normal syntax.
  (2026-12-04)
- **Investigation limits default to 50 tool calls, 20 minutes and $10.** They were raised from the
  brief's 12 calls, 4 minutes and $0.50 because an investigation should not be cut short.
- **The dollar budget is enforced between a turn's steps on an API account, and checked at the end
  on a subscription.** An API backend knows what each model call used, reports the running total
  before it runs that step's tools, and the tool registry refuses calls once the run's cost
  reaches the budget, as it does for the call and time limits. A command-line tool reports usage
  once, at the end, so there an over-budget run can only be flagged in its report. The step that
  crosses the line is paid for: the limit stops what comes after it. (2026-12-05)
- **Earlier investigations of the same alert come from the database.** The newest three finished
  investigations with the same alias or message are added to the prompt with their note ids; brain
  search is still offered for anything wider.
- **Each alert has one archived conversation.** Re-investigations see the earlier report and the
  chat list stays tidy. The report itself is a brain note.
- **A manual investigation still makes agent proposals.** They are never treated as trusted,
  because the proposal comes from the model.
- **A note is proposed after every investigation** once its task kind is above Observe. Closing is
  proposed only for noise, and only when the runbook allows it.
- **Writes from Brian refresh the alert at once** instead of waiting for the next poll.
- **OpsGenie's default query uses `recipients`, and the username is entered by hand.** OpsGenie's
  search syntax documents no `responders` field, and its API has no "current user" endpoint because
  API keys are not tied to a user.
- **OpsGenie is polled on a seconds schedule.** The minute-based schedule used for GitHub could not
  express a 60-second default.
- **A team query is optional.** Team alerts appear under their own filter on the On-call page.
- **Built-in on-call texts follow the shipped version until edited.** The investigator persona and
  the Default runbook are updated with the app for as long as the user has not changed them.
- **Fix pull requests are drafts, opened on a click.** When an investigation finds a real problem,
  Brian can plan a fix; opening the PR is a task kind that ships at Observe, and nothing is
  merged. (2026-10-14) The click starts the agent; the prepared pull request then waits for
  approval, because the click came before there was a commit or a description to approve.
  (2026-12-04)
- **Findings are not posted to Slack.** They go to the On-call page and the brain; posting waits
  for the Slack integration (see [roadmap.md](roadmap.md)). (2026-10-07)

## Brain

The first note type dates from 2026-09-28; the brief for the rest was written and built on
2026-10-14.

- **The brain is tiered to keep token cost down.** A short core profile rides on every call as a
  cached prefix; notes are retrieved on demand under a token cap; digests summarise a repository,
  alert type or agent so that agents read a summary instead of history; short notes on what each
  run learned are consolidated nightly. (2026-09-28)
- **The notes table started with PR reviews.** Later stages extended the same table instead of
  replacing it, so reviews, investigations and pipeline reports were searchable from the start.
  (2026-09-28)
- **The profile rides in the system prompt of every turn.** The agent runner's separate profile
  slot is unused, so agents do not get it twice.
- **Prompt caching is sent to every Anthropic-family endpoint.** The cache fields are standard
  parts of the Messages API. A compatible server that rejected them would fail its turns; none is
  known.
- **The cached prefix is kept byte-stable.** No timestamps or per-turn data go before the last
  cache breakpoint, and retrieved notes are added after it, in the latest user message.
- **Trimming keeps the first exchange as well as the last six messages.** The first exchange is
  often the task statement. The line that says turns were omitted goes into the first kept user
  message, not a separate system message, so roles keep alternating on every provider.
- **Search is hybrid: full-text plus embeddings, fused by rank.** With embeddings off, everything
  falls back to full-text search.
- **The embedding account must be picked.** Brian never sends notes to a provider just because a
  key for it exists for chat. Only note bodies are embedded, never secrets, API payloads or tool
  results.
- **Embeddings are stored per chunk, in vector tables created at runtime.** Notes over 1,500 tokens
  have several chunks, and the vector table can exist only once the extension has loaded, while the
  migration has to work without it.
- **The sqlite-vec extension is loaded from its platform package's file.** Its JavaScript loader
  resolves a path inside the packaged archive, where the system cannot load a library, so the
  packages are unpacked at build time.
- **Digests are mirrored as brain notes.** Full-text search, embeddings and automatic context then
  cover them with no extra index.
- **Investigations read their runbook's digest as well as the list of earlier investigations.** The
  list is kept because it carries note ids to cite.
- **An edited draft is stored before any model sees it.** When the user edits a drafted review or
  reply before posting, the draft and posted pair is written at once and the cheap model's "what
  changed" line is filled in afterwards, so an edit is never lost to a failed call.
- **Suggestions are never applied automatically.** Suggested people and services, and profile
  changes promoted by the nightly consolidation, are review lists the user applies one by one.
- **The morning and end-of-day briefs are agents with their own action.** Brian gathers the day's
  data itself, with no tool calls, and each run gets a fresh dated conversation.
- **The built-in brain agents write no "what was learned" notes about their own runs.**
- **The profile editor lives under Brain.** It started in Settings; old links redirect.

## Data retention

- **2026-12-04: History is deleted by age, with one setting.** Activity events, usage records and
  finished agent and pipeline runs older than `history_days` are deleted (a year by default, at
  least 30 days, 0 for never). Nothing was deleted before, and these three get a row for every
  turn and every run. One period for all three keeps the setting explainable: "history older than
  a year goes". A year is longer than any fixed range a view offers.
- **2026-12-04: What the user made or decided is not history.** Chats, notes, pull requests,
  alerts, investigations, proposals and the audit log are not deleted by age. The audit log is
  the record of what Brian did to outside systems and is removed only by the clear that names it.
- **2026-12-04: A shorter period asks first.** It deletes data that cannot be recovered, so
  `retention:set` is on the list of calls that wait for a yes in a main-process dialog. A longer
  period, or Forever, deletes nothing and asks nothing.
- **2026-12-04: Usage records are deleted, not summarised.** The cost shown on a chat is summed
  from them, so a chat older than the period shows no cost. Keeping monthly totals was
  considered and left out: nothing reads usage older than a month except that sum.

## Onboarding and reset

The brief was written on 2026-10-15 and the feature built by 2026-10-16.

- **Setup is a wizard with one decision per step, and nothing blocks.** Every step can be skipped,
  a failed connection test never stops progress, and "Finish setup" is always available. Quitting
  resumes at the saved step.
- **Onboarding changes no autonomy level by itself.** It explains the dial with one worked example
  and offers a short list of kinds people raise first, each behind its own confirm.
- **A reminder banner stays while setup is unfinished, or finished with nothing set up.**
- **Connection tests reuse the checks Settings already makes.** The logs step uses the same
  read-only call and expired-login detection as the on-call settings.
- **The model test picks a cheap model** (the cheap tier when it is on the account's provider,
  otherwise the cheapest suitable one) and records usage like any other turn.
- **A full reset takes two steps.** The first dialog lists what is deleted and what is not touched;
  the second needs the word `RESET` typed and five seconds to pass.
- **The reset happens at the next launch, before the database opens.** Brian writes a marker file
  that names the data folder, restarts, and wipes the folder right after the single-instance lock
  and before Electron opens its browser profile. Chromium's lock files are kept, and Electron
  recreates its own profile files at every launch.
- **The reset refuses to wipe anything that might not be Brian's folder.** It refuses a marker that
  names another path, a folder outside app data that is not the configured override, the home
  folder or any folder containing it, a filesystem root, the app-data folder itself, a symbolic
  link, and a malformed marker.
- **Reset and clears are reachable only from Settings.** They cannot be triggered from the menu-bar
  popover, agents or tools, the handler itself requires the typed confirmation, and the main
  process asks once more in its own dialog.
- **Lighter clears exist for credentials, the brain, chat history, and metrics with the audit
  log.** Each needs a typed word, runs in one transaction and writes an audit row.
- **Clearing the brain deletes every brain note,** including the documents of reviews,
  investigations, fix plans and pipeline reports. Their rows stay without the document, and the
  dialog says so.
- **Lighter clears offer no "export first".** A settings export holds none of what they remove.
