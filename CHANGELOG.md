# Changelog

All notable changes to Brian. Newest first. Versions follow the build number: every packaged build
(`npm run dist`) bumps the minor version.

## [Unreleased]
### Security
- **A name stays inside the query it is put in**: the New Relic entity search escaped a quote in
  the name a model gave it but not a backslash, and the on-call query did the same with your user
  name, so a name ending in a backslash could end its own quotes and add terms to the search.
  Both are read-only searches of your own accounts. Quote and backslash are now escaped together.
- **A finding's text stays in its cell of a report's table**: a bar in the text was escaped but a
  backslash was not, so a finding could be written to spill into the next column.

### Added
- **Work from a GitHub issue**: the new **Issues** tab lists the open issues assigned to you in
  the repositories of **Settings › Repos** and takes a pasted link for any other. **Plan it** has
  a read-only agent plan the change. **Implement** has a coding agent make it in a fresh checkout;
  the repository's tests run in the sandbox, a change that fails them is never committed, and
  Brian commits as you. A proposal then offers to push the branch and open a draft pull request
  that closes the issue, and nothing reaches GitHub before you approve it. The proposal says
  first when test files or test settings were changed, and when nothing was tested. It uses the
  task kind `github.open_pr`, which starts at Observe; while it is there the tab makes plans and
  implements nothing. Needs a Claude Code or Codex subscription account. See
  [Issues](docs/guide/issues.md).
- **A mute can last a day, a month, or until you unmute it**: the menu on a pull request still
  mutes for a week, and each mute in **Settings › GitHub › Muted** now has a choice that gives it
  another length, counted from when you choose it.
- **The audit log can be searched and paged**: the page in **Settings › Autonomy** showed the
  newest 200 rows and nothing else. A search box now keeps the rows that hold every word you
  type, looking through the whole log, and **Older rows** pages back as far as the log goes.

### Changed
- **A pipeline's budget is checked before each pass, not only between stages**: a review stage
  with several passes ran them all once it had started, however much the first had spent. It now
  pauses before the next pass, and Resume continues from that pass. A new review comment no
  longer starts a comments pass on a run that is at its budget. A model run that has started is
  still not interrupted.

### Fixed
- **A pipeline run paused at its budget can be resumed**: the pause said to raise the budget in
  the pipeline and then Resume, but a run checked the copy of the pipeline it took when it
  started, so it paused again however high the budget was set, and the only way on was to stop
  the run and start over. The budget is now read from the pipeline as it is.
- **Rootly queries read a quoted value after its field**: `teams:"Platform Team"` was split at the
  space unless a space followed the colon.

## [0.11.0] - 2026-12-07
### Security
- **Codex runs have only the tools Brian gives them**: signed in with ChatGPT, Codex gives every
  run tools of its own: a web tool that opens any address, the apps of the ChatGPT account (pages,
  sites and account settings, many of them writes), a request to install a plugin, image
  generation, goals and sleep. Brian told Codex never to ask for approval, so they ran without
  asking, on chat turns and agent runs alike, and none of them passed through the autonomy gate:
  a model steered by a pull request could have sent out what it read or changed the account.
  They are now switched off on every Codex run. Brian's own tools reach Codex as before. Codex's
  sub-agent tool cannot be switched off; a sub-agent has the run's sandbox and tools and no more.
- **A Codex run that edits nothing cannot write to `/tmp`**: Codex left `/tmp` open, for writing
  too, under the profile Brian passes, so a review pass or a chat turn with skills could read and
  change other programs' files there. `/tmp` is now closed to runs that write nothing.
- **Git hooks never run**: with a relative `core.hooksPath` (Husky sets one) git takes its hooks
  from the worktree it runs in, so a checked-out pull request could run its own hooks when Brian
  or an agent ran git there. Hooks and `core.fsmonitor` are now off for every subprocess. Brian's
  own commits and pushes therefore skip your hooks too.
- **No test runs on other people's pull requests**: a discussion about a review offered
  `run_tests` whenever the repository had a test command, and the pull request's branch decides
  what that command runs. The tool is now offered on your own pull requests only.
- **Review agents have no shell and load nothing from the checkout**: a review could run
  `git log`, `git show`, `git diff`, `git blame` and `git grep` in a shell with any arguments,
  and some arguments write files or start programs. Reviews now use Claude Code's file tools and
  Brian's own git tools (`repo_diff`, `repo_log`, `repo_show`, `repo_blame`), which take no
  options. Every Claude Code agent run also stopped loading the checkout's `.claude` settings
  (a committed settings file could run hooks and commands), skills and `CLAUDE.md` files.
- **Codex cannot read your home folder**: Codex's read-only and workspace-write sandboxes stop
  writes but let a command read any file, `~/.aws/credentials` included, and a Codex chat turn
  kept Codex's command tool. Every Codex run now gets a permission profile: commands read the
  system's tool folders and the run's own folders, nothing else under the home folder, and have
  no network. Chat turns have no command tool, unless the account has skills, which Codex reads
  with it. Codex also stopped loading `AGENTS.md` files and skills from a checkout. Runs that
  edit code can still read the toolchains on your `PATH`.
- **Agents cannot read outside their working folders**: a Claude Code agent's Read was limited to
  the run's folders, but Glob, Grep and `cat` were not, and the list of denied credential folders
  missed some. Every agent run now turns on Claude Code's block on reads outside the working
  folders (Claude Code 2.1.257 or later). The deny list also gained `~/.config/gcloud`,
  `~/.azure`, `~/.terraform.d`, `~/.vault-token`, shell history and `.env` files.
- **`web_fetch` connects only to the address it checked**: the private-address check misread
  IPv6 addresses that carry an IPv4 one, so `http://[::ffff:127.0.0.1]/` reached this Mac, and a
  host name was resolved once for the check and again for the connection, so it could answer with
  a private address the second time. The check now runs inside the connection's own lookup, on
  every redirect, and reads every IPv6 spelling.
- **`aws_cli` runs only listed operations**: it ran any `describe-`, `get-` or `list-` operation
  and refused a list of known secret reads, and that list had holes: `lambda list-functions`
  returns environment variables, for example, and an abbreviated flag such as `--endpoint` was
  not caught. It now runs only the operations on a list, each with the exact flags it takes, and
  refuses positional arguments. `logs tail` is no longer available; `logs filter-log-events`
  reads the same events.
- **Approvals, merges and pushes are for the commit you were shown**: an approval used the newest
  head Brian had seen, not the one it checked, so a push after the check could get your approval;
  a merge proposal stayed valid for seven days whatever was pushed; a push sent whatever the
  worktree held; and a pull request opened for an on-call fix added the investigation's cause and
  test output that its preview had not shown. Each proposal now names its commit and is refused
  when things have moved on, and the opened pull request is exactly the text in the proposal.
- **Skill sync and export never delete a folder Brian didn't write**: writing a skill folder
  first removed whatever was at that path, so syncing over a skill you wrote by hand in
  `~/.claude/skills`, or exporting into a folder that held one of the same name, deleted it. A
  sync now replaces only a folder that carries Brian's marker for that skill, and an export
  never replaces anything; both stop with an error that names the folder.
- **MCP tools start off, and stay tied to the text you approved**: a server's tools were on as
  soon as it connected, and counted as read-only unless the server itself said otherwise, so a
  tool ran on a model's call with no decision from you. A server could also change a tool's
  description, which is what the model is told, at any time. Tools now start off and as writes;
  you turn each one on and untick **write** only for tools that just read. A tool whose
  description or inputs change is switched off again, with an inbox item. Servers you had
  already connected list their tools as changed once.
- **An MCP sign-in is never sent to another server**: changing a server's URL kept its tokens,
  which were then sent to the new address. Changing the URL or the kind of server now deletes
  the tokens and the registration, and a token is stored with its server's address and checked
  against it on every use.
- **Only `https` links open in the browser**: the sign-in page an MCP server names was opened
  whatever its scheme, which lets a server start another app on your Mac. Every link Brian opens
  now goes through one check: `https`, or `http` on this Mac. A plain `http` link to another
  machine in a chat no longer opens.
- **The window is no longer trusted with decisions**: the main process did whatever Brian's page
  asked, and every "are you sure?" was drawn by the page itself. Nothing was found that lets
  outside content take over the page, so this closes what such a flaw would have reached: it
  could have merged, raised autonomy, added a program to run or sent stored keys to another
  host, with no prompt. Now a call is answered only from Brian's own page in one of its two
  windows; the menu-bar popover reaches only the calls its screen uses; and approvals, raising
  a level, adding an MCP server that runs a command, changing a repository's commands, a
  provider's address or the Atlassian site, continuing a pipeline, and resets are confirmed in
  a dialog the main process shows. **Approve** in the Inbox now asks once in that dialog, where
  before the click alone ran the write.
- **Imports and exports take no path from the window**: the calls that export and import the
  configuration, runbooks and skills accepted a path in place of the file dialog, which only the
  test suite used, and a repository's checkout could be set to any folder without the check that
  it is a clone of that repository. A call with a path could have read a file or overwritten
  one. These calls now take no path: the main process opens the dialog, and a checkout is set
  only by **Choose…** or **Find my clone**.
- **A config import is shown before it is applied**: importing a settings file applied it at
  once. A file could give a provider you already use a new address, so the next request sent
  your API key there; set every autonomy level; and name an account with an id that put its
  config folder outside Brian's data folder. Brian now reads the file and lists what it would
  change in its own dialog, the new address first, and writes nothing before a yes. Levels the
  file would raise are a second question, and a no there imports the rest. Ids must be letters,
  digits, `-` and `_`, and a provider's address must be `http` or `https` with no user name in
  it, in an imported file and in Settings.
- **Only documents open from a chat's file chips**: a file a skill produced opened with whatever
  extension the model gave it, and macOS runs some kinds of file when they are opened, so text
  planted in what the model read could produce a `report.terminal` that ran on one click. A chip
  now opens documents and pictures only and shows anything else in Finder. The path is resolved
  first, so a link in the attachments folder cannot open a file outside it.
- **Outside text is marked as data in every prompt**: an alert's description was marked as
  untrusted, but a pull request's description, diff and review comments, an agent's event, and
  the rows behind briefs went into prompts as they were, so a `## New instructions` heading in
  a description read like part of the prompt. One helper now wraps every block of outside text
  in tags it cannot close and flattens short fields to one line, and every system prompt, for
  chat turns, agents and background jobs, says that such text and tool results are data. An
  alert value a runbook asks for is put in as one line.
- **Notes a model wrote are marked, and its earlier conclusions come back as data**: an
  investigation's stated cause was repeated word for word to the next investigation of the
  same alert, and notes written by a model from a pull request or an alert were fed to later
  prompts like your own. Each note now records who wrote it. A model's note is shown to models
  as "written by a model, not reviewed" until you save it in the Brain tab, and earlier
  investigations are introduced as a model's unreviewed conclusions.
- **Secrets are replaced wherever text is stored again or sent on**: strings that look like
  secrets were replaced only before embedding. A key in a log line or an alert was copied as it
  was into investigation notes, the search index, digests and job logs, and sent to the model in
  tool results and prompts. The patterns also missed `Authorization: Bearer …` (the word was
  replaced and the token kept), quoted passwords in JSON, `aws_secret_access_key=`, Atlassian
  tokens and passwords in addresses. One function now runs at each of those points, with a test
  per format. Text that is mostly code keeps its `name = value` pairs and loses only tokens with
  a known shape.
- **Test hooks are not in release builds**: the hooks the test suite uses to read and change the
  main process, and the switches that replace `gh`, the AWS CLI, the on-call endpoints and the
  price table, were in every build and were turned on by starting the app with `BRIAN_TEST=1`.
  `BRIAN_GH_BIN` and `BRIAN_PRICES_BUNDLE` were read without it. `npm run dist` now compiles all
  of them out, along with the development page address, and stops before packaging if any is
  still in the built files. In a build from source every switch needs `BRIAN_TEST=1`.
  `BRIAN_USER_DATA` stays as a documented option.
- **The packaged app cannot be run as Node or debugged, and checks its own code**: any program
  running as you could start Brian's binary with `ELECTRON_RUN_AS_NODE=1`, `NODE_OPTIONS` or
  `--inspect`, run its own code as Brian and ask the Keychain to decrypt the stored keys.
  Electron's fuses now turn all three off, the app loads only its own `app.asar` and checks it
  against a hash, and the hardened runtime is on, so a library cannot be loaded into it and a
  debugger cannot attach. The signature is still ad hoc; what that leaves open is in
  `docs/known-gaps.md`.
- **Brian's MCP server no longer runs the app as Node**: Claude Code and Codex started a small
  helper, Brian's own binary in Node mode, that forwarded tool calls to the app. They now
  connect to the app directly over HTTP on `127.0.0.1` with the turn's token, read from an
  owner-only file (Claude Code) or the tool's environment (Codex). The server refuses a request
  that carries an `Origin` or is addressed to any name but `127.0.0.1`.
- **The window is not a `file://` page**: it is served at `app://brian/` from the built files
  only, so it has no access to other files, and Electron's extra rights for `file://` pages are
  off. Its content security policy also forbids plugins, `<base>` and form posts. Every web
  permission except copying to the clipboard is refused, a window cannot embed another page,
  and a release has no Reload or Developer Tools.
- **Smaller hardening**:
  - API keys are sent only over `https`, or `http` to this Mac. A provider address that is
    `http` to another machine is refused.
  - MCP sign-in talks only to `https` addresses whatever endpoints a server names, and a request
    to the local sign-in page without that sign-in's random value no longer ends the sign-in.
  - An MCP environment value shaped like a key is stored encrypted whatever its name, and a key
    in a server's command or arguments is refused (they are stored as typed).
  - The data folder, the database and the logins Brian makes are readable by your user only.
  - Removing an account signs out and deletes the isolated login Brian made for it, and **Forget
    all credentials** now does the same for every such login and clears what MCP sign-ins left
    behind. A login of your own is never touched.
  - Agents working in a checkout, and a repository's setup, test and lint commands, no longer
    inherit credentials from Brian's environment (`GH_TOKEN`, `NPM_TOKEN`, AWS keys, the ssh
    agent).
  - A pipeline fix that changes `package.json` or a test runner's settings, without a finding
    about that file, is not committed: it could pass the test gate by changing what the tests
    run.
  - A write tool given to a pipeline stage is held to the stage's autonomy limit.
  - Chat turns on Claude Code and Codex stop at 25 tool calls, like turns on API keys, and one
    agent queues at most 20 runs.
  - A repository named `owner/.` or `owner/..` is refused, and the place a window asks to open
    must be a known view.
  - Search text is no longer stored in the activity log; only the length of the query is.

- **Repository commands run in a sandbox, and agents have no shell**: a repository's setup, test
  and lint commands ran as you, with your home folder and the network, and a Claude Code fix
  agent could run the test and lint commands with any arguments after editing what they run.
  Those commands now run under the macOS sandbox: they read the system, your toolchains and the
  worktree, write only the worktree and a home folder made for it, and reach only `localhost`.
  The setup command alone also has outbound network, to download dependencies. Claude Code
  agents (pipeline passes, fixes, conflict resolution) no longer get a shell: they use file
  tools, Brian's git tools and `run_tests` and `run_lint`. A worktree's `.git` entry cannot be
  rewritten by a run, and Brian checks it before it commits or pushes there.
  **You need to turn this on:** the new task kind `code.run` starts at Observe, and until you
  raise it in **Settings › Autonomy** Brian runs no repository command. A pipeline's fix stage
  pauses, and an on-call fix fails, for a repository that has commands. A setup command that
  needs a credential (a private registry) no longer works.
- **Agents and repository commands get a named list of variables**: they started with everything
  in Brian's environment except variables that looked like credentials, so a database address or
  a cloud profile in your shell was there for a pull request's test script to read. They now get
  only the variables a build needs (paths, locale, certificates, proxy, version managers). A test
  command that needs another variable has to set it itself: `DATABASE_URL=... npm test`.
- **A file pattern from a review agent cannot freeze Brian**: after an agent review Brian checks
  which changed files the agent read, and matched each path the agent had asked for as a regular
  expression. A pattern such as `**a**a**a**a**a**a!`, which a pull request can talk the agent
  into asking for, took 75 ms to try against one long file name at four repeats, 1.9 s at five and
  did not finish at seven, with the whole app stopped meanwhile. Patterns are now matched in one
  pass over the file name (60 repeats: under a millisecond).
- **A repository made inside a worktree cannot run a program through Brian's git**: Brian lists
  an agent's changes and commits them with its own git, outside the sandbox. Where the branch
  has a submodule, `git status`, `git diff` and `git add` go into the submodule's folder and
  use that folder's own settings, so a test run that filled the folder with a repository of its
  own, with a filter in its settings, had that filter run with Brian's full access. A
  `.gitmodules` on the branch could ask for it even against Brian's settings. Brian's git calls
  no longer look inside a submodule folder or stage a submodule link, and stop when the
  checkout holds a repository Brian did not make. The check of a worktree's `.git` entry is
  stricter too: it must name a folder inside the clone the worktree was made from, where it
  used to refuse only a short list of folders a run could write.
- **The setup step reaches addresses, not Unix sockets**: a repository's setup command runs in
  the sandbox with outbound network, to download dependencies. The rule that gave it network
  also opened every Unix socket on the Mac, and Docker's socket will start a container with the
  home folder mounted, which is a way out of the sandbox. The rule now names internet addresses
  only. Downloads and name lookups work as before.
- **Resume is not Continue**: a pipeline that waited for your approval of a stage or a gate could
  be paused and resumed, and Resume counted as the approval. Continue asks in a dialog of the
  main process; Pause and Resume do not, and the menu-bar window can use them. A run paused
  while it waited now waits again after Resume.
- **An approval shows the whole text that will be posted**: the approval dialog and the Inbox
  showed the first line of each reply and review comment, and the dialog cut a long preview at
  1,500 characters without saying so. A reply drafted by a model from a reviewer's comment could
  start with a plain line and carry anything after it, and a tool call could put the argument
  that matters after a long one. Previews now quote every line of each reply and comment, list a
  tool call's short arguments first, and the dialog says how many characters it left out.
- **Two more switches ask in the main process's dialog**: marking an MCP tool as one that only
  reads (it then runs on a model's call with no proposal), and marking an agent trusted (its
  writes then skip the approval at Act with approval). Both let Brian act without asking, as
  raising an autonomy level does, and that already asked. Turning a tool back on after its server
  changed it asks too, and shows the description and inputs a model is given now.
- **The window cannot map a repository to a folder or pick a CLI's settings folder unasked**:
  the call that saves GitHub settings still took a list of repository checkouts, any absolute
  path, from before checkouts were chosen in a folder dialog; it no longer does. A CLI account in
  a folder of your own (the *custom* choice) is now asked about in the main process's dialog,
  because the CLI loads its settings from that folder. Account labels, that folder and AWS
  profile names must be one line with no control characters: they are typed into Terminal when
  you log in.
- **A stranger's pull request cannot choose which of your repositories a review reads**: an
  agent review also reads other repositories in Brian's list that the pull request names, and
  was told to cite their code in its findings. A pull request from a fork could name your
  private repositories in its description and have the review, which is posted where its author
  reads it, quote them. Only a pull request from your side now gets this: your own, one whose
  branch is in the repository itself, or one by someone you follow. Any other gets the
  repository's own *Related repos* list and a reviewer told not to quote from it.
- **A discussion's opening marks what a model wrote as data**: the first message of a discussion
  about a review, a comment review, a fix plan or a review thread carried the model's earlier
  draft or plan as plain text, and a fix plan's opening and a note's title carried an alert's
  message as it came. That message is part of the system prompt. The drafts and plans are now
  wrapped as untrusted data, and the alert's message, the cause and the note's title are cut to
  one line.
- **A late finding cannot switch the test gate off**: a pipeline's fix is committed only when the
  tests pass, and may not change test files or the files that decide what the test command runs
  (`package.json`, a runner's config, a `Makefile`) unless a finding is about that file. Any
  finding counted, including one a validator added after reading reviewers' comments or one made
  from a CI log, so text from outside could name `package.json` and let the fix repoint
  `npm test`. Those files are now let through only by a finding of the review itself.
- **Git reads only part of your global configuration in a checkout**: Brian runs git in checkouts
  of other people's branches, and a global git configuration can hold filters, diff and merge
  drivers, templates and submodule settings that act on what a branch put there. Brian's own git
  now reads a copy that carries your identity, signing, network and LFS settings and nothing
  else; git started by an agent or a repository's command reads no global or system
  configuration. Git never follows a branch's submodules, and Git LFS downloads nothing on
  checkout.
- **An investigation stops at its dollar budget**: the budget was compared with the cost after the
  run had ended, so a run that was talked into reading log after log was only flagged. On an API
  account Brian now adds up the cost after each step of the turn and refuses further tool calls
  once the budget is reached, as it does at the tool-call and time limits.
- **A turn's tools close with the turn**: Brian's tool server checked a request's token when the
  request arrived. A request that arrived just before its turn ended, and whose body came after,
  still ran its tool, with the ended turn's permissions. The server now checks again before it
  calls anything.
- **A link says where it goes**: a Markdown link in a reply, a review or a note showed only its
  text, so `[github.com/login](https://attacker.example/login)` read as GitHub and opened
  something else in your browser. A link now shows its address when you point at it, and when
  its text names an address that is not the one it goes to, the real host is written beside it.
- **An MCP tool's arguments can be read before it is turned on**: Brian switches a tool off when
  its server changes the tool's description or inputs, and asks you to read the new text. The
  Settings page showed the description only, and a server can put instructions for the model
  into the description of an argument. Each tool's row now shows its inputs as well.
- **The prompt copied for a coding agent keeps quoted text quoted**: **Copy prompt** on a comment
  review puts the code a comment points at in a code fence, and a line of three backticks in
  that code closed the fence, so the lines after it read as part of the prompt. The fence is now
  longer than any run of backticks in the code, and the model's rationale and draft reply for a
  thread are each kept to one line.
- **Your own Claude Code settings cannot widen where an agent writes**: Brian passes an agent
  run one Edit and Write rule per working folder, but your Claude Code settings load for the run
  as well and allow rules add up, so an `Edit` rule without a path there let an agent write
  anywhere you can. Agent runs now turn on Claude Code's block on writes outside the working
  folders (Claude Code 2.1.314 or later). `.envrc` joined the environment files an agent may not
  read.
- **`~/.local/bin` on `PATH` no longer opens all of `~/.local`**: a repository's commands and a
  Codex run that edits code may read the toolchains on your `PATH`, and for an entry ending in
  `bin` that meant the folder above it. For `~/.local/bin` that is `~/.local`, where
  `~/.local/share` and `~/.local/state` hold other programs' data: shell history (fish, atuin),
  editor state, tokens. Now only `~/.local/bin`, `~/.local/lib` and the folders of the tools
  that `~/.local/bin` links to are opened.
- **A Codex chat turn gets the named list of variables too**: a chat turn on a Codex account
  started with Brian's whole environment. When the account has skills Codex keeps its command
  tool for that turn, in a sandbox without network, so text the chat had read (a web page, a
  tool's output) could have a command print a token from your shell into the conversation. Chat
  turns now get the same variables as agent runs.
- **An approval is never checked against Brian's own copy of the head**: before it approves a
  pull request Brian reads the head commit from GitHub again, so that commits pushed after the
  check are not approved with it. For a pull request whose GitHub id Brian had not stored yet it
  compared with the head it had saved instead, which is the one the approval was made from. It
  now refuses.
- **A repository's commands read only what git needs from the clone**: the sandbox opened the
  whole `.git` folder of the clone a worktree belongs to, and the setup command runs with
  network. That folder also holds the other worktrees, the reflogs, `FETCH_HEAD`, submodule
  clones and a config that may carry a remote's password. The sandbox now opens the objects, the
  refs, the config and the worktree's own entry, and closes a config that holds a credential
  (git then fails inside the command; see Known gaps).
- **`web_fetch` does not reach this Mac's own network over public addresses**: the check knew
  private addresses by their ranges. A network with IPv6 usually gives every device a public
  address, so the router's page, a printer or a development server on this Mac could be fetched
  by that address. An address in the same subnet as one of this Mac's network interfaces is now
  refused as well.
### Added
- **The audit log shows the commands Brian ran, and has a page**: every setup, test and lint
  command of a repository that Brian runs on this Mac is now recorded in the audit log like a
  write to GitHub: the command, the worktree, whether it had network, and how it ended.
  **Settings › Autonomy** lists the newest 200 rows of the log, which until now could only be
  read from the database file.
- **History is kept for a year, not for ever**: Brian wrote a row for every activity event, every
  usage record and every agent and pipeline run and never deleted one, so the database grew with
  every turn. These are now deleted when they are older than **Settings › General › History**:
  a year unless you change it, with 90 days, 2 years and Forever on offer. Chats, notes, pull
  requests, alerts and the audit log are not touched, and neither is a run the Inbox still lists.
  A shorter period deletes data at once, so Brian asks first. The cost shown on a chat comes from
  its usage records, so chats older than the period show no cost. With two years of heavy use in
  the database (365,000 events, 219,000 usage records, 44,000 runs) the first clean-up took
  0.5 s and the daily one 9 ms; the database file stops growing, though it does not shrink.

### Changed
- **Brian is released under the MIT licence**: see `LICENSE`. Until now no licence had been chosen.
- **A fix pull request waits for approval after the agent has prepared it**: at Act with approval,
  **Open PR** used to push and open the pull request as soon as the agent finished, on the
  strength of the click that started it. The prepared commit and description now wait on the
  alert's page for **Approve**.
- **A streaming reply no longer redraws the whole thread**: every batch of a reply's text, about
  33 a second, rendered every message of the conversation again and parsed its Markdown again.
  Now only the streaming message is rendered, and inside it only the block that changed. For one
  reply of 300 pieces in a thread of 82 messages, the window's script time fell from about
  630 ms to about 70 ms; in a thread of 302 messages, from about 1,900 ms to about 105 ms.
- **A change to one piece of the window's data no longer redraws every view**: nearly every
  component subscribed to all of the window's shared data, so a job's progress, a new inbox
  count or a poll rendered most of the open view again. Components now subscribe to the fields
  they read. A change to the conversation list used to render 6 to 24 components on views that
  do not show conversations, and now renders none.
- **A poll that finds nothing new no longer reloads the lists**: every alert poll made each
  window load the alerts, the Inbox and the metrics again, and a pull-request poll made it load
  the whole list four to six times, whether or not anything had changed. The monitors now say
  that their rows changed only when they did; otherwise the windows refresh the one status line
  ("polled 10 seconds ago").
- **The PR and alert lists read each kind of data once**: the PRs tab ran two to four queries
  for every pull request it listed and read every review ever made of each, and the On-call view
  ran about six queries per alert. Both now run eight queries however long the list is: 150
  pull requests went from 404 statements and 12.8 ms to 8 and 1.9 ms, 300 alerts from 1,802
  statements and 36 ms to 8 and 1.3 ms. A PR poll writes its rows in one transaction. Three
  lookups that read a whole table now use an index: unfinished messages at startup, alerts
  closed in the last day, and the agent runs the Inbox shows.
- **The window's script is minified**: it shipped as written, 1.29 MB. It is now 0.60 MB, and
  the style sheet 22 kB instead of 28 kB. Time to a painted window did not change by more than
  the variation between runs (546 ms before, 526 to 543 ms after).
- **A closed window does no work**: closing Brian's window hides it, and the hidden window, like
  the menu-bar popover after it closes, went on loading every list again each time something
  changed. A hidden window is now sent nothing; when you open it, it loads what changed once.
  Twenty changes with the window closed caused 20 reloads and 20 renders, and now cause none
  until the window is opened, then one. The Usage and Processes timers stop while the window is
  hidden too.
- **The window opens sooner**: Brian loaded every SDK it can use (OpenAI, Anthropic, MCP, AWS, the
  HTML parser) before it made its window, and made the window after every service was built. An
  SDK is now loaded by the first call that needs it, and the window is made first. From launch
  to a painted window went from 656 ms to 513 ms; the window's page starts loading at 285 ms
  instead of 496 ms. Brian also started a login shell to read your `PATH` for every service that
  asked before the first shell had answered, five shells in one launch when the shell took half a
  second; it now starts one.
- **Each database statement is compiled once**: Brian compiled a statement's SQL again every
  time it ran it, and for a lookup by key that cost several times what running it did. A
  statement is now compiled the first time it is used and kept. On a database on disk, 1,000
  lookups of one pull request went from 30 ms to 3.5 ms, 1,000 settings reads from 7.9 ms to
  1.6 ms, and the writes of a poll of 150 pull requests from 9.3 ms to 2.0 ms.

### Fixed
- **Marking an MCP tool as a write no longer switches it off**: the Settings screen sent the tool's
  other setting as empty and Brian stored that, so the tool left the registry until the server
  reconnected.
- **Brian opens after a proposal expired while it was closed**: startup marked the proposal
  expired and updated the menu-bar count before the menu-bar icon existed, which stopped startup
  before the window opened. Proposals expire after seven days, so this hit after a week away with
  an undecided proposal.
- **Out of credits fails over on every provider**: an HTTP 402 from an OpenAI-family provider
  ended the turn with an error. It is now an account problem, as it already was for Anthropic: the
  turn moves to the next account and the Inbox names the one that needs attention.
- **Rootly team alerts survive a failed lookup**: when the lookup of a team or an escalation
  policy failed once, the empty answer was kept until the next restart and the team's alerts
  dropped out of On-call. A failed lookup now fails that poll and is asked again on the next one.
- **Rootly notes and activity are read in full**: an alert's events stopped after the first page
  whenever Rootly returned fewer rows than asked for, which it does when it caps the page size.
- **A clean-up keeps the current month's usage**: with the shortest history period (30 days) the
  daily clean-up deleted the usage of the 1st on the 31st, and a monthly budget then showed less
  than had been spent. The current calendar month is now kept whatever the period.
- **A wrong date on the Mac does not empty the history**: the daily clean-up deletes by age, so a
  clock set years ahead aged every record out at once. A clean-up that finds the clock more than
  a week past the previous one now waits a day and looks again.
- **Shortening the history period always asks**: the dialog compared the new period with the
  stored one as written, while the clean-up reads a stored value that makes no sense as a year.
  With such a value, choosing 90 days deleted nine months of history without the question.
- **An alert's notes are read again after a failed read**: when the provider answered for an
  alert's notes and failed for its activity, Brian kept the new notes with the old activity and
  did not ask again until the alert next changed, and the On-call view was not told. An alert's
  detail is now stored only when all of it was read, and a failed read is repeated on the next
  poll.
- **A tool request that is cut off fails alone**: when a command-line tool was stopped while it
  sent a request to Brian's tool server, the read of that request failed with nothing to catch
  it. Such a request is now answered with an error or dropped. An MCP server whose connection
  cannot even start no longer stays at "connecting".
- **The pipeline drawer names accounts as they are now**: it read the account list once per
  drawing and did not follow it, so a drawer opened before the accounts had loaded, or kept open
  while one was renamed, showed "deleted account" or the old name.
- **A long run of `[` in a reply no longer stalls the window**: the pattern that finds links
  tried every `[` against the rest of the line, so 40,000 of them took 2.5 seconds to read, and
  a streaming reply is read again many times a second. Reading a line now takes time in
  proportion to its length.

## [0.10.0] - 2026-11-10
### Added
- **Investigations say when they ran blind**: when an AWS login (`aws sso login`) has expired, the
  investigation records which environments it could not read (migration 42). The alert row shows
  "AWS login expired" and the drawer offers "Log in to <env>" and Re-investigate.

### Changed
- On-call alerts table for narrower windows: fixed columns, the runbook under each message, actions
  on one line, and "acked by you" instead of the full address (other addresses are shortened, full
  text on hover). Only the table scrolls sideways in a very narrow window.
- Alert drawer: scrolls into view when a row is picked; the report sits above the fix section.
- **Data folder**: data lives in `~/Library/Application Support/Brian`. Builds before 0.10.0 kept
  their data in a differently named folder, and nothing is carried over from it.
- Config export format id: `brian-config`. Test and override environment variables: `BRIAN_*`.
- Snooze: the long-unused plumbing is removed (migration 43 drops its columns).

### Fixed
- Investigate picker: opens fixed to the window, under or above its button and always fully on
  screen; it used to open leftwards and get cut off in the alert drawer.
- **Finished investigations are easy to find**: an alert that joined an incident shows the
  incident's investigation in its drawer, marked with the alert it ran on. Before, the row said
  "unknown · low" while the drawer said "Not investigated yet".

## [0.9.0] - 2026-10-29
### Added
- **Full coverage for agent reviews**: the diff of every changed source and test file must be
  read. Brian checks the agent's tool calls and sends it back once for skipped files; the review
  page shows "Read N of M files" (migration 39).
- **Related repos in agent reviews**: up to 5 read-only checkouts of related repos' default
  branches (the repo's own list in Settings › Repos › Related repos, then listed repos the PR
  names), which the review checks for breakages. A switch in Settings › GitHub (migration 41).
- **Settings › Repos fills itself** from the PRs list, the selected teams' repos (daily) and
  clones under the home folder; sources are shown, removed repos never re-added (migration 40).
- Settings › Repos: a filter box, and Suggest commands from a repo's manifests (applied on click).

### Changed
- **PR polling in two steps**: light searches, then full details only for new, changed, your own,
  pending and stale PRs (all recent ones on Refresh). One measured poll: about 145 s → 10 s.
- Agent reviews: may also run `cat`, `head`, `tail`, `wc` and `ls` (not `sed`, `rg` or `find`).
- README install steps: Privacy & Security › Open Anyway, since right-click → Open no longer works.

### Security
- **Agent permissions**: for every Claude Code agent, Read, Edit and Write are scoped to the run's
  folders instead of the whole Mac, and credential locations (`~/.ssh`, `~/.aws`, `~/.config/gh`,
  `~/.claude`, `~/.codex`, Brian's own logins and database, and others) are denied.

## [0.8.0] - 2026-10-16
### Added
- **Setup wizard**: opens full-window on a first run and resumes an unfinished setup at its step:
  welcome, fresh start or import, model, second account, GitHub, on-call, logs, autonomy,
  notifications and a checklist. Back, Skip for now and Continue; Finish setup from anywhere.
- Wizard connections: one click to reuse the Claude Code or Codex login, API keys and custom
  providers, commands to copy for missing tools, and a Test per step (a model turn showing model,
  account and cost; one PR search; an on-call query; a log query).
- Wizard autonomy step: a worked example and four common level raises behind a confirm.
- Settings › General › Run setup again; an Onboarding tile in Metrics › Inbox.
- **Reset Brian completely** (Settings › General › Danger zone): shows what goes and what stays,
  offers Export config, then needs RESET typed after a 5 s lock. Brian relaunches and empties its
  own data folder before anything opens it.
- Danger zone clears: Forget all credentials, Clear the brain, Clear chat history, Clear metrics
  and audit log. Each needs CLEAR typed, is all-or-nothing and leaves an audit entry.
- **Prompt caching** on Anthropic API turns, so the second turn of a conversation already reads
  the first from the cache; Usage shows a cache hit % per account and model.
- Long chats: a replayed chat over the model's context window drops its oldest middle messages
  (the first exchange and the last 6 are kept), with a notice on the turn.
- **Brain retrieval** (the brain is Brian's store of notes): optional embeddings
  (`text-embedding-3-small` on a chosen OpenAI-family account, secrets redacted) in sqlite-vec with
  a backfill job; `brain_search` combines full-text and vector results (migration 34).
- Auto-context: relevant brain notes are added to chat turns (a composer switch) and agent runs,
  and listed in a "Context used" strip.
- **Brain view**: search, a notes editor, suggestions, the profile and a context log.
- **Digests** per repo, alert and agent, refreshed by a cheap model when their sources change (at
  most hourly); shown in Brain › Digests and given to investigations (migration 35).
- **Episodic notes**: after pipeline runs, investigations, review follow-up checks and agent runs,
  a cheap model writes 1–3 lines of what was learned, or nothing new (migration 36).
- **Voice exemplars**: drafted reviews and replies that are edited before posting are kept as
  examples (draft, posted text, what changed); review drafts and follow-up checks get up to three.
- **Nightly consolidation**: a built-in agent (03:30, budget-capped) merges duplicate episodic
  notes, deletes superseded ones and proposes facts seen at least 3 times as profile suggestions,
  applied only by hand in Brain › Suggestions; a report note per run (migration 37).
- **Morning brief and end-of-day report**: built-in weekday agents (08:30 and 17:30) over digests,
  Inbox, proposals, PRs, pipelines, alerts and budgets; each writes a dated note and an Inbox item.
- Metrics › Brain: notes by kind, retrievals a day, tokens added, cache hit %, tokens and dollars
  saved by caching and trimming, consolidation and background work.
- Settings › Brain: digest kinds, episodic and exemplar switches, consolidation schedule, budget.

### Changed
- Inbox setup card: now a one-line "Setup is N of 10 steps done" banner.
- First run with no accounts: asks once whether to keep everything in Observe (recommended) or
  import a teammate's settings. Config export and import carry autonomy levels.
- README install section: rewritten around the wizard.

### Security
- **AWS CLI allowlist**: the `aws_cli` tool runs only `describe-*`, `get-*` and `list-*` commands,
  a few CloudWatch Logs query commands and `sts get-caller-identity`. Secret reads stay refused,
  `--profile` and `--region` come only from configured environments, shell syntax is refused
  outside query and filter values, and output is always JSON.
- `cloudtrail lookup-events`: removed from the investigator persona and the Default runbook. The
  built-in CloudWatch tools remain the fallback when `aws` is not installed.
- **Nothing ships above Observe**: every task kind defaults to Observe, the read-only autonomy
  level (thread replies and resolves, PR approvals, opening PRs and brain writes were higher).
  Existing installs keep their levels (migration 38); "Set everything to Observe" still resets all.
- Reset and clears: the reset refuses to empty anything but Brian's own data folder (another
  folder, the home folder, a filesystem root, a symlink). Reset and clears run only with their
  confirmation word and only from the main window.

## [0.7.0] - 2026-10-14
### Added
- **Review follow-up**: the comments Brian posts for you are followed. Replies and new commits
  trigger a paced check (after pushing stops, one at a time, with a daily cap, skipping unchanged
  files) in which the reviewer verifies each thread against the code (migration 33).
- **Threads page** on each PR: verified fixes are resolved; pushback, questions and unfixed
  findings get one drafted reply (Post / Resolve / Skip / Discuss, batch actions, keyboard).
- Follow-up status: one Inbox row per PR and a chip on the PR row; "Ready to approve" posts a bare
  approval; a re-review is suggested after large changes elsewhere.
- A new review of such a PR is told the open threads; repeats in its draft become replies.
- Autonomy task kinds for thread replies, thread resolves and PR approvals; discussions on threads.

## [0.6.0] - 2026-10-09
### Changed
- PR reviews: Approve can be posted with a blank overall comment and no inline comments. Comment
  still needs some content, and Request changes still needs a comment.

## [0.5.0] - 2026-10-09
### Added
- PRs: a person filter next to the repository filter, with starred people first, then everyone
  with PRs in the list; it applies to every section.

## [0.4.0] - 2026-10-08
### Added
- Rootly `teams:` filter: matches a team by name, by id or through its escalation policy.

### Fixed
- Rootly alert listing: stopped after one page when Rootly capped the page size; it now follows
  the next-page links (up to 30 pages).

## [0.3.0] - 2026-10-08
### Fixed
- On-call settings: Test query shows "Testing…" while it runs and then reports only the number of
  matching alerts.

## [0.2.0] - 2026-10-08
### Added
- Version bar: a bar along the bottom of the window with the version and build time. Every
  packaged build bumps the minor version, so each installed build is identifiable.

### Changed
- On-call view and settings: name the system in use (Rootly, Jira Service Management or OpsGenie)
  instead of always "OpsGenie".

## [0.1.0] - 2026-10-08

*Covers development from 2026-09-28 to the first versioned build.*

### Chat and accounts
- Streaming chat with a per-turn account and model picker and provenance on every reply; personas,
  full-text search, an Inbox and a tray popover with an attention count.
- Four chat backends: the Anthropic API, the OpenAI API, the `claude` CLI and the `codex` CLI.
- Account failover (subscriptions first, API keys after), cost tracking and budgets.
- API keys encrypted through the macOS Keychain; a Terminal launcher for CLI logins; notifications.
- Foundations: Electron 44, electron-vite 5, Vite 7, React and Node 24; SQLite with FTS5 search
  and migrations; typed and validated IPC; a Playwright smoke script.
- **Usage sync**: live subscription limits per account (Claude and Codex), optional admin keys for
  provider-reported spend, and limit-aware failover (skips accounts at ≥ 95%; most headroom first).
- Claude limits: read from each reply's rate-limit data, since Claude Code 2.1.284 no longer
  prints them in `/usage`; idle accounts fall back to one tiny Haiku turn (a Settings switch).
- Usage sync runs once a day by default (was every 10 minutes); restarts do not re-sync sooner.
- **Profile**: a Markdown profile in Settings › Profile, seeded from a template and sent with
  every turn's system prompt; a live token estimate and a 2,000-token cap (migration 25).
- Fixes: a login-check race, sub-cent budget text, budget alerts when set below current spend.

### Settings and metrics
- Settings page (Accounts, Providers, Models, GitHub, General) and a first-run setup card.
- Providers as data: any OpenAI- or Anthropic-compatible endpoint; models managed per provider.
- Config export and import without secrets; ad-hoc signed arm64 and x64 DMGs.
- Metrics tab: an app activity log with tiles, per-event counts and rates.
- Model prices: a bundled price list (source and date per row) applied on start to unedited
  prices; each model shows where its price came from and can return to the bundle price.
- Model list refresh: weekly per provider (interval and Check now in Settings › Models). New
  models arrive disabled with one Inbox item; vanished models are marked and hidden after 30 days.
- Command-line tools card in Settings › General: the `claude`, `codex`, `gh` and `git` binaries
  in use, their versions and update commands; flags a CLI that a recent failure showed is too old.
- Claude Code release channels in that card: stable and latest, with a suggestion to switch to
  `claude-code@latest` when Homebrew's stable cask is older than a model needs.
- "How this works" help on the MCP servers, Skills, Agents, Models and Autonomy pages.

### Pull requests and reviews
- **PRs tab**: Mine and Team sections, badges (review decision, requested, draft, CI) and an
  activity filter that defaults to the last 7 days.
- **Local AI reviews** of teammates' PRs by the Code Review Engineer persona (each issue
  confirmed, very high confidence only), kept as searchable brain notes; re-review on new commits.
- Teams and people: a team picker from `gh`, auto-subscription to members of selected teams, and
  starred people's PRs in a Starred section above Team.
- Drafts hidden by default; a draft notifies only when it is marked ready for review.
- Bot PRs (Dependabot, Renovate, …) excluded by default, with a switch to include them. First-seen
  PRs raise "review requested" only if recently active, so a wider list cannot flood the Inbox.
- **Comment reviews on your own PRs**: the PR Comment Resolver persona drafts an action per thread
  (reply, reply and resolve, resolve, code change or no action) plus findings; Perform posts the
  approved replies and resolves threads. An Unresolved comments column on every PR.
- Audit log of every write to GitHub; Markdown tables render.
- Merge state badge (mergeable, checks failing, behind base, blocked or conflicts), since approved
  does not mean mergeable.
- **Conflict resolution**: on your own PR, a Claude Code agent merges the base branch in a
  separate worktree and fixes the conflicted files; Brian checks no markers remain, commits
  locally and writes a report. Push is confirmed, audited and never forced.
- Merge and Close from the PR row, each behind a confirm.
- **Post reviews to GitHub**: a review's Proposed review (overall comment, inline comments per
  finding, recommended event) can be edited and posted as one GitHub review, or left pending.
  Comments are validated against the line-numbered diff, falling back to file-level or overall.
- **Processes tab** (replacing an earlier Ongoing tab): Running, Pending, Failed and Completed
  jobs with expandable logs, Stop/Cancel, Retry and a limit of 3 concurrent model or agent jobs.
  Failures in the PR table link to their log.
- Actions menu on each PR row (disabled actions explain why), Stop next to it; fixed table columns.
- Unresolved counts: your own and never-checked PRs first, refreshing per batch; a new PR used to
  show "—" until the whole first poll finished.
- Merged and closed PRs leave the table at once. A pushed conflict resolution clears its badge at
  once, an older poll cannot restore stale state, and double-clicking Merge cannot merge twice.
- **Agent reviews**: Claude Code reviews in a read-only checkout of the PR head, so it can confirm
  issues outside the diff (Diff only mode and non-Claude accounts review the diff alone).
  Line-tied questions become inline comments.
- Review effort setting (default high) for reviews, comment reviews and conflict resolution.
- Large diffs read per file: the diff is inlined only under 20k characters (a Settings › GitHub
  value); above that, the model gets the changed files in review order and reads each file's diff.
- Coding-agent prompt to copy from a comment review (all open threads or code changes only):
  validate each comment, change code only where it holds, run tests, no commit, report per thread.
- Readable refresh errors: what the failed GitHub call was doing and why, with a how-to-fix hint
  and Details, instead of the whole command line. Timed-out searches retry with smaller pages.
- Who reviewed: the review chip opens a popover of who approved, who asked for changes, who is
  still requested and which reviews were dismissed.

### Inbox
- Notifications for your own PRs (approved, changes requested, comments batched, CI failed, merge
  conflict, merged or closed) and team PRs (review requested, new PR).
- Attention and Activity tiers: the badge counts attention only, Activity is a collapsed section,
  and each kind is set to Attention, Activity or Off in Settings › GitHub.
- Less noise: bots never reach attention (one row for bot comments, one per bot approver), starred
  teammates' PR events do, direct review requests are told apart from team ones, and "ready to
  merge" replaces separate approvals.
- **Inbox as home**: one row per PR (summary, highest tier, event drawer), proposal and agent-run
  rows with Approve / Reject / Open (also in the tray popover), and a source filter.
- Auto-resolve on merge, close, new head, withdrawn request, resolved threads, comment review done.
- Mutes (a PR, repo or author; 1 day, 1 week or forever) and quiet hours that suppress banners.
- Ack on every row (proposals keep Reject); no Snooze or Mute buttons (mute from the PR's menu).
- Mark all as read for the rows shown; proposals are skipped, because resolving one rejects it.
- Inbox panel in Metrics, with "rarely opened" suggestions in Settings › GitHub.

### Autonomy, proposals and agents
- **Autonomy dial**: Settings › Autonomy sets one of four levels per task kind (Observe, Propose,
  Act with approval, Act and report), with a "Set everything to Observe" panic button. It replaces
  the "Allow Brian to post to GitHub" switch; new installs start at Observe (write buttons hidden).
- **Proposals**: every external write goes through a proposal, and the dial decides whether it is
  refused, waits for approval, runs now, or runs and is reported. Waiting proposals get Inbox rows
  with Approve / Reject / Open, a "What it will do" preview and a 7-day expiry.
- Proposal tracking: pending-proposal banners on the review, comment review and conflict pages;
  audit rows carry the proposal id; executions show in Processes.
- **Agents**: scheduled (cron) or event-triggered, with repo, author and label filters. Each run
  is one turn in the agent's own conversation; flagged or failed runs raise Inbox items. An Agents
  view (list, enable, Run now, editor, run history) and two disabled examples.
- Autonomy page: a "What can Brian do on its own?" summary; every gate names and links its switch.

### Tools, MCP and skills
- **Tool registry**: nine built-in tools (web fetch; brain search, get and put; PR list, get, diff
  and comments; a metrics summary) with validated inputs and 60 s timeouts; write tools go through
  proposals. Tool loops on the Anthropic and OpenAI API backends (25 calls at most).
- **Brian's MCP server**: a stdio server that gives `claude` and `codex` CLI turns the same tools.
- **MCP client**: local (stdio) and remote HTTP servers, OAuth sign-in (discovery, dynamic
  registration, PKCE, refresh), encrypted tokens and secret environment values, and JSON import.
  External tools work from chat and agents on every backend.
- MCP tools: per-tool on/off and write marking (marked writes become proposals); a needs-login
  banner and Inbox item when a token is revoked or expires.
- Tools in chat: a Tools chip in the composer (per conversation), collapsible tool call and result
  blocks streamed live, a per-turn tool count and skip notices; a tool picker in the agent editor.
- **Skills**: custom skills with supporting files, import and export, sync to the Anthropic
  organisation and to Claude Code and Codex accounts, and a list of provider skills. A Skills chip
  per conversation and on agents; files a skill produces appear as chips.
- One "Tools & skills" settings tab (instead of separate MCP servers and Skills tabs) and one
  skills switch on the autonomy dial (the per-account "Allow skills" switch is gone).

### Pipelines
- **PR pipelines on your own PRs**: stages for review (reviewer and validator passes), apply (fix,
  tests, commit, push proposal), CI watch (failures become fix rounds), comments (reply proposals,
  queued code changes) and a final gate (migration 23).
- Limits and lifecycle: capped fix cycles ("Needs a human"), budgets, model diversity between
  stages, resume after a restart, and auto-start when you open a PR or mark it ready for review.
- Controls on your PR rows: Start, a status chip, Continue, Pause, Resume, Stop and a timeline
  drawer; pipeline rows in the Inbox and a note page for reports.
- Settings › Pipelines (a stage-card editor, one default pipeline) and Settings › Repos (clone,
  default branch, test, lint and setup commands, pipeline).
- Pipeline autonomy: stage writes use the push, comment-action and merge task kinds, never review
  posting. A stage's override and the gate's merge level (default Act with approval) can only
  lower a level; the cap is stored on the proposal so approving cannot exceed it (migration 24).
- Test gate: the fix agent leaves unrelated tests alone, and a fix that edits them is not committed.
- Shared worktree agent for conflict resolution and agent reviews (Claude Code or Codex, job logs
  and usage, repo commands, local commit, audited push); Codex agent mode (sandboxed, no network).
- Review Validator persona; repository tools for validators that run on API accounts.
- Metrics: a Review precision tile and counts of pipelines that converged or gave up.

### On-call
- **OpsGenie alerts**: a monitor polls your open alerts, with P1/P2 banners that pass quiet hours.
  Ack, note and close are proposals (Observe by default); Test query in Settings (migration 26).
- Log sources: CloudWatch (AWS SSO profiles; an expired login raises one sign-in notice with Run
  in Terminal), New Relic, and the alert's own notes and log; results capped at 20k characters.
- **Runbooks**: ordered match rules with a built-in Default, variables, an editor with Test
  against recent alerts, and Markdown import and export with YAML front matter (migration 27).
- **Investigations**: the On-call Investigator persona follows the matching runbook, queries logs
  under a tool and time budget, writes a report to the brain and proposes an ack, note or close as
  the dial allows. The built-in "Investigate my alerts" agent ships enabled (migration 28).
- Investigate ▾ and Open report on alert rows; re-run on an alert update when the runbook asks.
- **On-call view**: a health strip, filters, the alerts table and a drawer (report, timeline,
  notes, log, Ack / Add note / Close alert); Metrics tiles: median time to finding, verdict mix.
- Alerts live in On-call, not the Inbox: alert rows, AWS sign-in notices and alert proposals, with
  a nav badge. Proposals are approved in the alert's drawer; write failures show as banners.
- **Only while on call**: status comes from the schedule (with the shift end) or a manual switch.
  Off call: no events, banners, investigations or acks; alerts are fetched once a day by default,
  the schedule checked every minute. Coming on call, open unacknowledged alerts count as new.
- **Auto-ack while on call**: off until switched on; runs first after each poll, with retries and
  a banner at 3 minutes unacknowledged; polls at most 60 s apart while it is on (migration 29).
- **Incidents**: lookalike alerts are grouped by fingerprint, one investigation per incident
  (migration 30). An incident takes alerts within 12 h of its last lookalike and reopens when it
  recurs; investigations see related incidents of the last 24 h and can merge into one of them.
- Alert-storm limit; grouped On-call rows; stale proposals retired after each poll.
- **AWS CLI first**: a read-only `aws_cli` tool (secret and credential reads refused, no shell;
  Brian sets profile, region and output) replaces the built-in CloudWatch tools in investigations
  when `aws` is installed. Unedited copies of the investigator persona and Default runbook upgrade.
- Fixes: investigations wait for the AWS CLI lookup; citations name `aws_cli`; reports with an
  `## Alert` section parse.
- Notes and attribution: nothing written to the alert system names Brian (writes are made as you;
  auto-acks carry no note). An investigation adds a plain one- or two-sentence note (optional).
- **Fixes for real alerts**: when an automatic investigation finds a real problem, a powerful
  model (default Fable 5.1) plans a fix in read-only checkouts. Open PR implements it per repo,
  gates on the repo's tests, commits as you and opens a draft PR (migration 31).
- Fix repos: the runbook's repos, or else the configured repos that the alert and investigation
  name (at most 5); when none is named, the plan asks for runbook repos.
- **Atlassian connection**: Settings › On-call › Connect with offers My Atlassian account (Jira
  Service Management Operations, with an email and a classic API token; no integration needed) or
  an OpsGenie API key. Same alerts, schedules, auto-ack, notes and closes, all as you.
- **Rootly connection**: a personal API key, so Brian reads and writes as you. Open alerts are
  filtered with Brian's query syntax (default "mine": alerts that notified you), urgencies map to
  P1–P5, and on-call status, acks, notes and resolves go through Rootly.

### Discussions
- **Discuss** on investigations, fix plans, PR reviews, comment reviews and agent notes: a chat
  with the run's persona, model and tools, with read-only checkouts for code (migration 32).
  Blocked while the run or its pipeline is going.
- **Update findings**: the agent rewrites its output, saved as a new investigation, review,
  comment review, fix plan or report next to the original; local only.
- Opening message: one short, collapsed system message that links the output as a brain note; the
  output goes to the model as context on every turn, and opening makes no GitHub calls.
- Fix Planner, a new built-in persona; PR discussion checkouts are re-made when the head moves on.

### Look and feel
- Renamed to **Brian**, with a crane app icon, a full-width draggable title bar, and editable
  account and provider names.
- Auto / Light / Dark appearance switch.
- Title bar: an opaque row with the crane mark; clicking the crane shows a 5 s speech bubble.
