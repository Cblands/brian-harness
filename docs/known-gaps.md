# Known gaps

This page lists what Brian does not do yet, what has only been tested against stand-ins, and
limits you may run into. Each entry was checked against the code. Planned features are in the
[Roadmap](roadmap.md), and the reasons behind design choices are in [Decisions](decisions.md).

## Building and installing

- **No published builds.** Brian is built from source. `npm run dist` makes an app and a disk
  image for the Mac it runs on (Apple Silicon or Intel). They carry an ad-hoc signature and are
  not notarised, so a copy moved to another Mac has to be allowed in **Privacy & Security**
  before it opens.
- **An ad-hoc signature proves nothing about who built the app.** The packaged app refuses to
  run as plain Node, checks its own code archive and runs under the hardened runtime, but
  anything running as you can still replace the whole app with another build, and the hardened
  runtime has to leave library validation off because an ad-hoc signature names no team. Both
  need a Developer ID signature to close.
- **The build tools carry open advisories.** `npm audit --omit=dev` covers everything that ships
  in the app; it reports nothing, and continuous integration fails when it reports a high one.
  `npm audit` over the development dependencies does report advisories, in the packaging chain:
  `electron-builder` and the versions of `tar`, `glob` and `minimatch` it and `node-gyp` bring.
  No compatible update is published for them. They run when the app is built, over the
  project's own files and the archives the build downloads, and are not part of the built app.
- **Keys do not carry over between a development run and a packaged build.** Stored secrets are
  encrypted for the app identity that saved them. A key saved by one shows as "needs
  credentials" in the other and must be entered again.
- **Keychain prompt.** The first time a locally built app stores a secret, macOS can ask for
  access to the Keychain.
- **No cross-architecture builds.** npm installs the native modules (SQLite and its vector
  extension) for the build machine only, so `npm run dist` builds for that architecture. Build on
  the kind of Mac you want to run it on.
- **Reset leaves two things behind.** A worktree made from a checkout you mapped in
  **Settings › Repos** stays registered in that checkout until you run `git worktree prune`
  there. The Keychain item that holds the encryption key is not removed; with the database gone
  it protects nothing.

## Accounts, usage and prices

- **Codex does not report the model it used.** Turns on "Default model" are recorded as
  unpriced.
- **An aborted subscription turn records no usage.** The command-line tool sends its usage at
  the end, so the partial cost of a stopped turn is lost.
- **A tool loop that fails partway records no usage for the steps that completed.** The error
  ends the turn.
- **Prices are not fetched.** No provider has a pricing API. Prices come from a file bundled with
  each release, and a model the file does not know arrives unpriced. The bundled OpenAI prices
  were taken from a summarised pricing page; check them in **Settings › Models**.
- **A new model can need a newer Claude Code** than Homebrew's stable `claude-code` cask
  provides. The command-line tools card shows the update command, which may switch to
  `claude-code@latest`.
- **Not exercised:** continuing one subscription's session with a different model.

## Chat, tools and skills

- **Prompts are on the command line of `claude` and `codex`.** The system prompt, which includes
  your profile and the persona, is passed as an argument, so another user of the same Mac can
  read it in the process list while a turn runs. Tokens and keys are never passed that way.
- **An MCP server that takes its key as a command-line argument cannot be added as typed.** Brian
  refuses a command or argument that looks like a key, because those are stored unencrypted. Put
  the key in an environment variable and have the command read it, for example with
  `sh -c 'exec server --key "$KEY"'`.
- **A model server on another machine must use `https`.** A provider address that is plain `http`
  to anything but this Mac is refused, including one on your local network.
- **A model with `web_fetch` can send text out in an address.** The tool makes a `GET` request
  to any public address a model names, without a proposal, and a read-only MCP tool takes
  whatever arguments a model gives it. A model steered by something it read can use either to
  send out what else it read in that chat. Brian does not limit the sites a chat may fetch;
  choose the tools of a chat or an agent with that in mind.
- **`web_fetch` knows the networks this Mac is attached to, not the ones behind them.** It
  refuses private address ranges and the subnets of this Mac's own network interfaces. A machine
  with a public address on another subnet of an office network, or one reached only through a
  VPN's routes, is fetched like any public site; only that network's firewall says otherwise.

- **Skills that run scripts do not work on Claude Code accounts.** Skill turns there have no
  shell tool.
- **The list of Claude Code's bundled skills is fixed** in each release and may be out of date.
- **Skill turns on API-key accounts were tested only against a local mock** of the provider's
  Messages, Files and Skills endpoints.

## Inbox and autonomy

- **The audit log page shows a row in one line.** A row holds an action's stored fields cut at
  300 characters; the search in **Settings › Autonomy** looks through the whole stored action,
  but reading the rest of a long one means opening the `audit_log` table in the database with a
  SQLite tool. The search matches words, not dates: to reach a day, page back with **Older rows**.
- **A mute starts at a week.** The menu on a pull request mutes it, its repository or its author
  for a week. Another length (a day, a month, until unmuted) is set afterwards in
  **Settings › GitHub › Muted**; there is no custom end date.
- **Placeholder task kinds.** `slack.post`, `gmail.label`, `gmail.send`, `jira.comment` and
  `jira.transition` appear in **Settings › Autonomy**, but nothing uses them yet.

## Pull requests

- **Diff-only reviews see little.** A review on an account that is not a Claude subscription, or
  with review mode set to diff only, is given the description, the commits and the diff. It
  cannot read the rest of the repository.
- **Agent reviews do not run tests or builds.**
- **Posted reviews are anchored to the commit that was reviewed.** If the pull request moved
  since, GitHub can show the comments as outdated. The page warns and suggests a re-review.
- **Comment reviews never change code.** A "code change" recommendation posts only its reply.
  The model sometimes writes "See below" in the document's response column in place of the reply
  text; the actions panel always has the full reply.
- **Conflict resolution needs a Claude subscription account** and does not run the project's
  tests. The report suggests checking the worktree before pushing.
- **Brian's commits and pushes skip your git hooks.** Hooks are turned off for every git call
  Brian or its agents make, because a hook can come from the branch being checked out. A
  `pre-commit` or `commit-msg` hook does not check Brian's commits, and Git LFS's `pre-push` hook
  does not upload: a fix that adds a new LFS-tracked file pushes the pointer without the file.
- **Checkouts hold Git LFS pointers, not the files.** Brian's git and the git an agent or a test
  command starts do not download LFS content, because the branch names the server it comes from.
  A test that needs an LFS-tracked asset fails in a pipeline or an on-call fix.
- **Brian's git uses part of your global git configuration.** Identity, signing, proxy and
  certificate settings, URL rewrites, the SSH command, the global ignore file and Git LFS's
  filter are carried over; everything else is not. A filter or a merge driver you defined
  globally does not apply to Brian's commits and merges (one defined in the repository's own
  `.git/config` does), `merge.conflictStyle` is git's default, and submodules are never fetched
  or updated. The copy is refreshed every five minutes.
- **Agent review cost on large pull requests has not been measured.** Diffs over 20,000
  characters are not put in the prompt; the agent reads them file by file.

## Pipelines

- **Tested only against stand-ins.** Pipelines were verified end to end against a scripted `gh`
  and a local git remote, not on a real GitHub pull request.
- **Stage skills and extra tools reach only passes on API-key accounts.** Passes on Claude Code
  and Codex ignore them.
- **A pipeline's budget is checked before a model run, not during one.** That is before each
  stage and before each pass of a review stage. A model run that has started is not interrupted,
  so a run can overshoot by the cost of one: one review pass, one fix, or one comment review.
- **An answer that cannot be parsed pauses the run.** This applies to reviewer and validator
  passes. **Resume** tries again.
- **A fix is committed untested when the repository has no test command.** The lint command's
  result is logged but does not block the commit.
- **Files a test or lint run leaves in the worktree are committed with the fix,** unless the
  repository's `.gitignore` covers them.

## Issues

- **Not yet run with a real coding agent.** Work from an issue was verified end to end in the
  window with a scripted stand-in for Claude Code, against a scripted `gh` and a local git remote,
  and with unit tests on real git. It has not been run on a real Claude Code or Codex
  subscription. The agent run, the test run, the commit and the push are the code the pipeline
  and on-call fixes use.
- **GitHub issues only, one repository per issue.** The branch is pushed to that repository;
  Brian does not push to a fork, so where you cannot push the proposal fails and says so.
- **Brian does not pick issues up by itself and does not comment on them.** A planner's question
  for the reporter is shown to you and goes no further.
- **The issue is read once.** The plan is made from the issue as it was when you pressed **Plan
  it**. A comment added later is seen only by **Plan again**.
- **Only test files are called out.** The proposal names the test files and test settings a
  change touched. Other files that run code later (a CI workflow, a build script, a new
  dependency) are in the list of changed files and in the diff, and are not flagged.
- **A repository with no test command gets an untested commit.** The proposal's title says
  "(untested)".
- **The assigned list is capped.** At most 100 issues are listed for each 20 repositories of
  **Settings › Repos**.

## Agents and sandboxing

- **A test command does not see your shell's variables.** Repository commands and agents start
  with a fixed list of variables (paths, locale, certificates, proxy, version managers). A test
  suite that needs another one, such as `DATABASE_URL`, has to set it in the command itself:
  `DATABASE_URL=postgres://localhost/test npm test`. There is no per-repository list of extra
  variables to pass.

What the sandbox is and why is in [Security](security.md#code-from-a-repository-runs-in-a-sandbox).

- **A repository command can reach anything that listens on this Mac.** Test suites start
  servers on `localhost`, so the sandbox leaves it open, and its rules cannot close single
  ports there. A test can therefore talk to a local database, a development server, or a proxy
  that runs on this Mac, and through such a proxy to the internet. Brian removes the proxy
  settings from the command's environment; it cannot stop a command that guesses the port.
- **The setup command has outbound network.** It runs code from the branch (install scripts, for
  example) before any agent has worked. It has no home folder and no credentials, but it can
  send out what it can read: the repository's code.
- **Private package registries do not work.** A repository command gets no credentials from
  your environment and cannot read `~/.npmrc`, a credential helper or your ssh agent. A setup
  command that needs a token to download dependencies fails, and there is no setting that hands
  it one.
- **Every worktree starts with empty caches.** The sandbox's home folder is made for one
  worktree and deleted with it, so each run downloads its dependencies again.
- **Some tools do not run in the sandbox.** Docker, the keychain, Unix sockets (a test that
  talks to a server of its own over one fails; over `localhost` it works) and a path written as
  `/tmp` rather than taken from `TMPDIR` are closed. A browser that starts a sandbox of its own
  was not tried.
- **Only nvm was run here.** For rustup, pyenv, rbenv, asdf and Volta Brian opens the manager's
  folder for reading and names it in the manager's own variable, since `HOME` has moved. None of
  the five was installed where this was built.
- **A Claude Code agent can run the test and lint commands and nothing else.** It cannot run one
  test file, a build, a code generator or a formatter. Codex can, inside its own sandbox.
- **`code.run` does not cover the commands a Codex agent runs itself.** Those are held by
  Codex's sandbox, at every level. At Observe Brian gives Codex a read-only sandbox for review
  passes, and does not start a fix for a repository that has commands.
- **A command stopped at its time limit can leave processes behind.** Brian stops the command
  it started; a process that command started may keep running until it exits.
- **Apple marks `sandbox-exec` as deprecated.** It still ships with macOS. If a later release
  removes it, Brian stops running repository commands instead of running them unconfined.
- **The block on reads outside an agent's folders needs Claude Code 2.1.257 or later.** An older
  version ignores the setting, and then Glob and Grep can read outside the run's folders, apart
  from the credential paths on the deny list. Brian does not check the version.
- **The block on writes outside an agent's folders needs Claude Code 2.1.314 or later.** With an
  older version, an `Edit` or `Write` rule without a path in your own Claude Code settings lets
  an agent write outside its folders, apart from the paths on the deny list.
- **Claude Code's limits are checked by hand, not by a test.** Checking them takes a signed-in
  Claude Code and a turn with a model, which the test suites do not have. With Claude Code
  2.1.332, an agent run started with Brian's settings was refused Read, Glob, Grep and Write
  outside its folders, and Read, Edit and Write of an environment file inside them, also when
  the name was spelled in another letter case (`.ENV`); Grep and Glob left such a file out of
  their results. A later version of Claude Code is not checked until someone runs it again.
- **Codex's limits in a turn with a model are checked by hand too.** The profile is tested
  against Codex's own sandbox (`codex sandbox`) whenever the tests run where Codex is installed.
  In turns with a model on Codex 0.174, read-only and writable, commands, the patch tool and the
  image tool were all held by the profile, and so was a sub-agent the run started. Codex marks
  permission profiles as beta.
- **Codex's own tools are switched off by name.** Brian turns off the ones Codex 0.174 gives a
  run signed in with ChatGPT: the web tool, the account's apps, plugins, image generation, goals
  and sleep. A tool that a later Codex adds under another name is there until Brian names it.
- **A Codex run can start sub-agents.** No setting of Codex 0.174 takes that tool away. A
  sub-agent has the same sandbox and the same tools as the run that started it, so it can do
  nothing the run could not, but it is not counted against the run's limits and uses the
  account's allowance.
- **A Codex run that edits code reads only the toolchains named on `PATH`.** A tool that needs
  another folder under the home folder, such as a version manager's settings file or a package
  cache in `~/.npm`, fails there with "Operation not permitted". The same holds for a
  repository's commands, and for a tool in `~/.local/bin` that reads another program's folder
  under `~/.local/share` or anything under `~/.local/state`.
- **A repository's commands cannot use git when the git config holds a credential.** Brian closes
  a `.git/config` with a password or token in it to the sandbox, and git cannot start without
  its config: `git describe` in a build script fails with "Operation not permitted". Move the
  credential to a credential helper (`gh auth setup-git`, the macOS keychain helper). The check
  reads the config for known shapes; a credential written another way is not noticed.
- **A Codex run reads the whole `.git` folder of a worktree's clone,** not only what git needs
  from it. Its commands have no network.

## On-call

- **Tested only against stand-ins.** The alert providers, CloudWatch and New Relic were verified
  against fakes built from the vendors' documented formats, not against real accounts. Details
  that remain unconfirmed for OpsGenie: whether `owner:` in a query takes the email address or
  another form of the user name, and whether the schedules endpoint lists schedules you are on
  through a team. If it does not, name your schedules in **Settings › On-call**.
- **Shift ends** are known only for the periods where the schedule's timeline names you.
- **An investigation's dollar budget stops a run only on an API account.** On a Claude Code or
  Codex subscription the cost is known when the run ends, so the tool-call and time limits are
  what stop it. A model without a price in **Settings › Models** counts as costing nothing. The
  model call that crosses the budget is still paid for, and so is the report written after it.
- **OpsGenie's REST API ends on 2027-04-05.** Use Jira Service Management or Rootly after that.
- **Automatic acknowledgement needs Brian running and the Mac awake.** Nothing is acknowledged
  while the app is closed or the Mac sleeps, and your alert provider escalates as usual. Brian
  polls and does not receive webhooks, so an acknowledgement lands up to one poll (60 seconds by
  default) after the alert opens.
- **Incident grouping is a heuristic.** Alerts that describe one outage in different words are
  separate incidents unless an investigation says they are the same.
- **An investigation interrupted by quitting is marked failed** on the next launch. It is not
  resumed.
- **Fixes** were verified with real git and a scripted agent, and with Claude Code against a
  local repository and a scripted `gh`, not on a real GitHub repository. They need a Claude Code
  or Codex subscription account. The investigation's cost limit does not apply to them: planning
  may run for 20 minutes and implementing for 30 minutes per repository.
- **Run in Terminal** needs the AWS CLI on Terminal's `PATH`.
- **Posting findings to Slack** is on the [Roadmap](roadmap.md).

## Brain

- **Background features spend tokens.** The two brief agents each run one turn every weekday on
  the agent's model (Auto by default). Episodic notes cost one cheap-model call per finished
  pipeline run, investigation, follow-up check or prompt agent run. Pick a cheaper model for the
  briefs on the Agents page, or switch features off in **Settings › Brain**.
- **Automatic context uses a fixed similarity threshold** and, without embeddings, a count of
  matching words. Tune it in **Settings › Brain** if it adds too much or too little.
- **With embeddings on, query text leaves your Mac.** The text of every brain search and of every
  message that automatic context searches for is sent to the embedding account, with strings that
  look like secrets redacted.
- **Marking outside text is not a guarantee.** Prompts wrap text from pull requests, alerts,
  logs and notes and tell the model it is data, and a model can still be talked into things by
  what it reads. What limits the damage is what a run can do: its tools, the sandbox and the
  autonomy level of each write. At Act and report, an investigation's verdict alone can
  acknowledge or close an alert, and a follow-up check alone can resolve a review thread.
- **Tested only against mocks.** Prompt caching, context trimming, embeddings, digests, episodic
  notes, voice examples, consolidation and briefs were verified against mock provider endpoints,
  not against a live provider.

## Setup wizard

- **Some paths were not exercised end to end:** using an existing Claude Code or Codex login, a
  model test on a real subscription, the alert query test against a real on-call account, and
  `aws sso login` from the Logs step. The wizard was tested against a mock provider, a logged-out
  `gh` and a scripted AWS CLI.

## Metrics

- **A chat older than the history period shows no cost.** The cost on a message and on a chat is
  summed from usage records, and those are deleted when they pass **Settings › General ›
  History** (a year by default). The chat itself stays.
- **The database file does not shrink after a clean-up.** The freed space is used again, so the
  file stops growing; nothing compacts it.
- **A large first clean-up pauses the app briefly.** It runs on the main thread: about half a
  second for a year of heavy use. The daily one takes milliseconds.
- **Some counters never move.** Nothing records `pr_opened` or `ticket_picked_up`, so the **PRs
  opened** tile stays at zero. The Slack and email events and the **Drafts created** tile wait
  for those features.
