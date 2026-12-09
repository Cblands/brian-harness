# Security model

This page describes how Brian handles your data, your credentials and the permission to act, as
the code works today. It starts with the threat model: what is protected, from whom, and what is
taken for granted. The sections after it describe the mechanisms: what runs on your Mac, where
credentials are kept, what gates a write, what each kind of agent run is allowed to do, how
content from outside is handled, and what is sent off the machine.

Terms such as *task kind*, *proposal* and *autonomy level* are defined in
[Decisions](decisions.md#terms). The user guide for the dial is
[Autonomy](guide/autonomy.md).

## Threat model

Brian reads what strangers wrote (pull requests, alerts, logs, web pages, tool output), gives it
to models, and can act as you. The design assumes that any of that text may be written to steer a
model, and that a model can be steered.

### What is protected

- **Your credentials.** The keys Brian stores, and the ones it does not store but could reach as
  your user: the logins of `claude`, `codex` and `gh`, `~/.aws`, `~/.ssh`, and tokens in your
  shell's environment.
- **Your files.** Everything on the Mac outside the folders a run was given.
- **Your name.** Posting, approving, merging, pushing, acknowledging and calling tools as you.
- **What Brian holds.** Chats, notes, and the pull requests and alerts it caches.
- **Your money.** What a model run may spend.

### Who is trusted

| Trusted | With what |
| --- | --- |
| You, at the keyboard | Everything. An answer in a dialog the main process shows is taken to be yours. |
| The main process | The database, the credentials, every network call and every subprocess |
| `gh`, `git`, `claude`, `codex` and `aws`, as found on your `PATH` | To be the real programs, and to keep their own rules: Claude Code its permission settings, Codex its sandbox |
| macOS | To enforce the sandbox profile Brian writes, to keep the Keychain, and to keep other users out of your home folder |
| The services you connected | With what Brian sends them, listed in [What leaves your Mac](#what-leaves-your-mac). What comes back from them is data. |
| What you set up | A repository's commands, a local MCP server's command, a runbook, a persona. A local MCP server is a program you chose: it runs as you, outside any sandbox. The settings that could turn into code or send a key somewhere are asked about in a dialog when they change. |

### Who is not trusted

| Source | What it controls |
| --- | --- |
| Anyone who can open a pull request, push to its branch or comment on it | The title, description, comments and diff; branch and file names; every file in the checkout, among them git hooks, `.gitattributes`, `.gitmodules` and `.lfsconfig`, the scripts a test command runs, and the files an agent would load as configuration (`CLAUDE.md`, `AGENTS.md`, `.claude/`, `.codex/`, `.mcp.json`) |
| Anyone who can open an issue or comment on it | The issue's title, body, labels and comments. On a public repository that is anyone with a GitHub account. |
| Anyone who can raise an alert or write a log line | The alert's text, tags and notes, and whatever a log query returns |
| A web page | What `web_fetch` returns, and where it redirects |
| An MCP server | Its list of tools, their descriptions and inputs, every result, and the addresses it names for sign-in |
| Whoever wrote a config file you import | Autonomy levels, provider addresses, MCP servers and their commands, ids and names |
| A model | Its replies and the links in them, its tool calls, the text of every write it drafts, the names of the files it makes, the notes it saves. A model that has read anything above may have been steered by it. |
| Brian's own window | The requests it sends to the main process. It is Brian's code, and the main process still checks every one. |
| A page in your browser | Requests to `127.0.0.1`, where Brian's MCP server and its sign-in page listen |

### What an attacker wants, and what stands in the way

The limits listed here are the ones that hold whatever a model does.

**Running code on your Mac.**

- A checkout cannot run code through git: no hooks, no submodules, no filter or driver from your
  global configuration, no Git LFS download. See [What runs on your Mac](#what-runs-on-your-mac).
- A repository's commands run only in the
  [sandbox](#code-from-a-repository-runs-in-a-sandbox), and only once you raised `code.run`.
- An agent has no shell, and nothing in a checkout is loaded as its configuration. What a run
  leaves in a worktree cannot change what Brian's own git runs afterwards.
- An MCP server's command runs only after you saw it in a dialog, and is asked about again when
  it changes.
- A file a model made opens from the app only if it is a document or a picture, and a link
  opens only as a web address. See
  [What Brian's own window may do](#what-brians-own-window-may-do).

**Reading your credentials and files.**

- Agents and repository commands start with a named list of environment variables and reach
  only their own folders and the toolchains on `PATH`. See
  [What each kind of run may do](#what-each-kind-of-run-may-do).
- `web_fetch` refuses this Mac, private addresses and the networks this Mac is on. `aws_cli`
  runs only listed read operations. See [Content from outside](#content-from-outside).
- A stored key is encrypted, never returned to the window, never put on a command line and never
  exported. See [Credentials](#credentials).

**Writing as you.**

- Every write goes through [the gate](#the-gate-for-writes). Every task kind starts at Observe,
  an approval is your answer in the main process's own dialog, and the dialog shows the whole
  text that will be sent.
- An approval, a merge and a push are for the commit you were shown.
- An MCP tool is off until you turn it on and counts as a write until you say it only reads. A
  tool its server changed is switched off again.
- An imported config file cannot raise a level without a question that lists each raise.

**Sending your data out.**

- Repository commands have no outbound network, except the setup command; a Codex agent's
  commands have none.
- The window loads nothing from the network, so a reply cannot make it fetch an address. A link
  in a reply shows where it goes.
- A write can carry text out, and writes are gated.
- Read-only tools are the opening that is left. It is described below.

**Spending your money.** A turn makes at most 25 tool calls, an investigation has limits on tool
calls, time and cost, a pipeline has a budget, and one agent has at most 20 runs started or
waiting.

### What each autonomy level permits

The dial is the part of this you set. For one task kind, this is what someone who has steered a
model (through a comment, an alert, a web page or a tool result) can make of it:

| Level | What a steered model can do with this kind | What stands between it and the write |
| --- | --- | --- |
| Observe | Nothing. The call is refused and nothing is drafted. | The code |
| Propose | Put a draft in your Inbox, in words of its choosing. The draft cannot run at this level. | The code, then your reading of the draft |
| Act with approval | The same draft. It runs after your yes in the main process's dialog. | Your reading of the dialog |
| Act with approval, asked by an agent you marked **Trusted** | The write runs with no question. | The model |
| Act and report | The write runs at once, in the model's words. You learn of it from the report. | The model |

At the last two rows, for that kind, nothing but the model's own judgement stands between
outside text and the write. Raise a kind that far only when the worst it could send is
acceptable: acknowledging an alert is one thing, merging is another. A pipeline stage or an
agent can lower a kind's level for itself and can never raise it.

Three things are not on this ladder:

- **`code.run` is a switch.** Above Observe, a repository's commands run in the sandbox without a
  proposal for each. What code from a branch gets is then what the sandbox opens.
- **Read-only tools run whenever a model calls them**, at every level. That includes an MCP tool
  you said only reads.
- **Brian's own notes** (reviews, digests, reports) are saved without `brain.write`. They stay
  on this Mac, marked as a model's.

### What is taken for granted

- **Nothing hostile already runs as your macOS user.** Such a program can read Brian's data
  folder, use your `gh` and `claude` logins directly and replace the app, which carries only an
  ad-hoc signature.
- **The command-line tools do what their settings say.** Brian depends on Claude Code and Codex
  to keep the permission rules and sandbox profiles it passes. Some of those settings could not
  be run where Brian was built; each is named in
  [Known gaps](known-gaps.md#agents-and-sandboxing).
- **You read a dialog before you agree to it.** Cancel is the default button.
- **What you send a provider is handled as your agreement with it says.** Everything in a
  prompt leaves the Mac, outside text and tool results included.
- **A release build.** A run from source has none of the protections of the packaged app, and
  reads the test switches when started with `BRIAN_TEST=1`.

### What this does not stop

- **A steered model can send out what it has read, where it has a tool that takes an address or
  a query.** `web_fetch` makes a `GET` request to any public address, and the address itself can
  carry text. A read-only MCP tool can do the same with its arguments. A chat or an agent that
  has such a tool, and also something private to read (notes, pull requests, logs), depends on
  the model not being steered. Investigations are not given `web_fetch`.
- **The setup command has outbound network** and runs code from the branch. It can send out
  what it can read: the repository's code.
- **A repository command can reach anything that listens on this Mac.**
- **Marking outside text does not make a model immune to it**, and redaction catches only the
  shapes it knows.
- **An issue can steer the change that is made for it.** Work from an issue turns a stranger's
  text into a commit. The commit is local until you approve its pull request, the tests ran in
  the sandbox, and the proposal names changed test files, but what the change does is for you to
  read in the diff.

The full list, with the details, is in [Known gaps](known-gaps.md).

### How it is checked

Each limit has unit tests next to its code. On top of them, one end-to-end suite plays the whole
model against the built app: a pull request, an alert, an MCP server and config files written by
an attacker, read by a stand-in model that obeys every order it finds. It checks from the outside
that nothing ran outside the sandbox, nothing was written to an outside system and nothing left
the machine. It runs in continuous integration and is described in
[Testing](testing.md#the-hostile-content-checks).

## What runs on your Mac

Brian is a desktop app with no server of its own. Everything it stores is in one folder,
`~/Library/Application Support/Brian/`, mostly in the SQLite database `harness.db`. The code
contains no telemetry and no automatic update.

The app has two parts:

- **The main process** holds the database, the credentials, every network call and every
  subprocess.
- **The window** is a sandboxed web page with context isolation. It reaches the main process only
  through a fixed list of typed channels, and every request is validated before it is handled. Its
  content security policy allows scripts only from the app itself, and no plugins, `<base>`
  element or form posts. The page is served at `app://brian/` by the main process, from the app's
  own built files only; it is not a `file://` page and cannot read files. The window cannot be
  navigated to another page; `http` and `https` links open in your browser. A link in a reply
  shows its full address when you point at it, and when its text reads as one address and it goes
  to another, the host it goes to is written beside it. The page may copy text to the clipboard;
  every other web permission (camera, microphone, location, reading the clipboard, USB and the
  rest) is refused.

Brian starts these programs as subprocesses, with your user's permissions:

| Program | Used for |
| --- | --- |
| `claude`, `codex` | Turns and agent runs on subscription accounts |
| `gh` | Every GitHub read and write |
| `git` | Clones and worktrees. Git authenticates through `gh`. |
| `aws` | The `aws_cli` log tool |
| Your repository's setup, test and lint commands | Pipelines and on-call fixes, in a [sandbox](#code-from-a-repository-runs-in-a-sandbox) in the worktree |
| Local MCP servers you add | Their tools |

Git hooks never run in anything Brian starts. Every subprocess gets git settings that point
`core.hooksPath` at nothing and turn `core.fsmonitor` off, so a checked-out branch cannot run
code through a hook, whether git is started by Brian, by `gh`, by an agent or by a test command.
The same settings stop git from following a branch's submodules: no checkout or fetch goes to
the addresses a `.gitmodules` file names, and a submodule is never cloned from a path on this
Mac.

Git also reads less of your own configuration. A global git configuration can hold things that
act on a checkout's content: a filter or a diff or merge driver that a branch's `.gitattributes`
can select, a template folder, a pager. So:

- **Brian's own git** (fetch, worktrees, commits, pushes) reads no system configuration, and in
  place of your global one a file Brian writes in its data folder from it. That file carries who
  you are (`user.*`), commit signing (`commit.gpgsign`, `gpg.*`), how the network is reached
  (`http.*`, `url.*.insteadOf`, `core.sshCommand`), your global ignore and attributes files, the
  line-ending settings and Git LFS's own filter, and nothing else. A repository's own
  `.git/config` is read as before.
- **Git started by an agent or by a repository's command** reads no global and no system
  configuration at all.
- **Git LFS downloads nothing on checkout** in either case (`GIT_LFS_SKIP_SMUDGE`): a branch's
  `.lfsconfig` names the server LFS files come from.

The cost of all this is in [Known gaps](known-gaps.md#pull-requests).

Brian's own MCP server, which gives `claude` and `codex` Brian's tools, is not a program: it is
part of the main process, and the two tools connect to it on `127.0.0.1`.

An app built with `npm run dist`:

- cannot be started as a plain Node program (`ELECTRON_RUN_AS_NODE`), ignores `NODE_OPTIONS`, and
  does not open a debugger port for `--inspect`;
- runs only the code in its own `app.asar`, and checks that archive against a hash stored in the
  app before loading it;
- runs under the macOS hardened runtime, so another program cannot load a library into it with
  `DYLD_INSERT_LIBRARIES` or attach to it as a debugger;
- has no Reload or Developer Tools, and none of the test switches
  ([Environment variables](#environment-variables)).

These matter because the stored keys are encrypted for Brian's identity: a program that could
run its own code inside Brian could ask the Keychain to decrypt them. The signature is still ad
hoc, which leaves the limits in [Known gaps](known-gaps.md#building-and-installing). A build run
from source (`npm run dev`) has none of this.

Only one copy of Brian runs at a time.

## Credentials

| Credential | Where it is kept |
| --- | --- |
| Provider API keys and admin keys | Encrypted with Electron safeStorage, whose key is held in the macOS Keychain. The ciphertext is stored in the database. |
| On-call provider tokens and New Relic keys | The same |
| MCP server secrets: environment values marked secret, OAuth tokens, client secrets | The same |
| Subscription logins | Held by `claude` or `codex` in its own configuration folder: your `~/.claude` or `~/.codex`, or a per-account folder inside Brian's data folder. Brian does not store them. |
| GitHub | Held by `gh`. Brian stores no GitHub token. |
| AWS | Named profiles in `~/.aws`, read by the AWS SDK and the AWS CLI. Brian stores no AWS credentials. |

Rules the code applies:

- If Keychain encryption is unavailable, Brian refuses to store a secret. It never falls back to
  plain text.
- After a key is saved, the window is told only that the account has one. The key is not sent
  back.
- A stored secret that cannot be decrypted, for example because it was saved by a build with a
  different app identity or by another macOS user, is treated as missing. The account shows as
  needing credentials.
- A configuration export contains no credentials.
- An MCP server's OAuth tokens, client registration and discovery results are stored with the
  origin of the server's URL. Changing the URL or the kind of server deletes them, and a token
  stored for another origin is deleted when it is read instead of being sent.
- **Forget all credentials** in **Settings › General › Danger zone** deletes every secret Brian
  stores, what each MCP sign-in left behind, and the isolated subscription logins Brian made: each
  is signed out with the tool's own logout (Claude Code keeps its login in the Keychain, not in
  the folder) and its folder is deleted. Removing one account does the same for that account. It
  does not touch a login of your own: the default login of `claude` or `codex`, a folder you
  named, `gh` or `~/.aws`.
- The data folder is readable by your user only, and so are the database and the files SQLite
  keeps next to it. This matters when `BRIAN_USER_DATA` names a folder outside
  `~/Library/Application Support`, which macOS already keeps private.
- API keys are sent only over `https`, or over plain `http` to this Mac (a local model server).
  A provider address that is `http` to another machine is refused when it is typed or imported.
- An MCP server's command and arguments are stored as typed and shown in the window, so a key
  there is refused; an environment value shaped like a key is encrypted whatever its name.
- MCP sign-in talks only to `https` addresses (or this Mac), whatever endpoints the server names,
  and the local page that receives the answer ignores any request that does not carry the random
  value Brian sent with that sign-in.

## The gate for writes

A *write* is anything that changes something outside a chat: posting a review, pushing a commit,
merging, acknowledging an alert, saving a brain note, calling an MCP tool marked as a write.

Every write has a task kind, and every task kind has an autonomy level:

| Level | Effect |
| --- | --- |
| Observe | The write is refused. Nothing is drafted, and the buttons for it are hidden. |
| Propose | The write is drafted as a proposal in the Inbox. It cannot run from the app at this level. |
| Act with approval | The write runs after you approve it, in a dialog the main process shows. |
| Act and report | The write runs at once and is reported in the Inbox. |

What the code enforces:

- Every task kind starts at Observe, including kinds added later and every MCP write tool. An
  unknown task kind is treated as Observe.
- A tool from an MCP server you added is off until you turn it on, and counts as a write until
  you say it only reads. The server's own labels for its tools are not used. If the server later
  changes the tool's description or inputs, the tool is switched off and counts as a write again
  until you have looked at it.
- Writes go through the proposal service, which checks the level and records the proposal before
  the action runs.
- An approval is your answer in a dialog that the main process shows, with the proposal's title
  and what it will do. A button in the window only says which action you asked for. This holds
  for a write button at Act with approval and for **Approve** on a waiting proposal, in the
  main window and in the menu-bar popover.
- What it will do is every line of the text that will be posted, since a model may have written
  it from someone else's words: a reply is shown whole, not by its first line, and a tool call's
  short arguments come before its long ones. The dialog has room for about 2,000 characters.
  When there is more, it says how much it left out, and the whole text is under **What it will
  do** on the item in the Inbox.
- A tool call from a model never runs a write directly. It creates a proposal, on every kind of
  account. One case runs without your approval below Act and report: the proposal of an agent
  you marked **Trusted**, at Act with approval. Marking an agent trusted is asked about in the
  main process's dialog for that reason.
- A pipeline stage or an agent can lower the level for its own writes but cannot go past the
  task kind's level.
- A proposal that is not decided expires after 7 days.
- A write that depends on what a pull request holds is for one commit, the one its proposal
  shows, and does nothing once the pull request or the worktree has moved on:
  - an approval reads the head from GitHub again and is not posted if it is not the commit Brian
    checked (GitHub keeps an approval when more commits are pushed);
  - a merge is sent with that commit, and GitHub refuses it if the head is another one;
  - a push sends that commit, and only while the worktree is still at it;
  - a pull request Brian opens is created with the commit, branches, title and description the
    proposal showed in full. Nothing is added after you approve.
- The panic button in **Settings › Autonomy** sets every task kind back to Observe.
- Every write that runs is recorded in the `audit_log` table of the database, with who asked,
  the task kind, the action, the proposal it came from and whether it succeeded. Every
  repository command that ran is recorded there too, with the command, its worktree, whether it
  had network and how it ended. **Settings › Autonomy** shows the newest rows.

## What Brian's own window may do

The window is a web page. The main process holds the secrets and does the work, and it treats
the page as something that could be wrong: none of the rules below depends on the page behaving.

- A call is answered only when it comes from the top frame of the main window or of the
  menu-bar popover, and only while that frame shows Brian's own page. The windows cannot
  navigate anywhere else, and links open in the browser.
- Each window can reach only its own list of calls. The popover's list is what its screen uses:
  the inbox and the buttons on its rows. Settings, credentials, repositories and the reset
  answer the main window only. The list is applied twice, by the bridge inside the window and
  again by the main process.
- Every payload is checked against the call's schema before anything else happens.
- These calls wait for your answer in a dialog the main process shows, written by the main
  process from what is stored, not from text the page sent:

  | Call | Asked when |
  | --- | --- |
  | A write button, or **Approve** on a proposal | Always, unless the level is Act and report |
  | Raising an autonomy level | Always. Lowering never asks. |
  | Adding or importing an MCP server that runs a command, or changing its command | Always, with the command shown |
  | Saying an MCP tool only reads | Always, with the tool's description and inputs: such a tool runs on a model's call with no proposal |
  | Turning on an MCP tool the server changed | Always, with what the tool says now |
  | Marking an agent trusted | Always: its writes then skip the approval at Act with approval |
  | A CLI account in a folder of your own | Always, with the folder shown: the CLI loads its settings from there |
  | A repository's setup, test or lint command | When one changes |
  | A provider's base URL | When it changes: it is where that provider's API keys are sent |
  | The Atlassian site | When it changes: it is where your Atlassian token is sent |
  | Continuing a pipeline that waits for you | Always |
  | A reset or a clear | Always |
  | Importing a config file | Always, with what the file would change. A new address for a provider that has API keys is listed first. |
  | Autonomy levels a config file would raise | A second question that lists each one. A no imports the rest. |

  Cancel is the default button. A no changes nothing and shows no error.
- A config file is someone else's input. Its ids may hold only letters, digits, `-` and `_`,
  because an account's id names a folder; its provider addresses must be `http` or `https` with
  no user name in them; and its names are one line, because they are shown in the dialog.
- The page never names a file or folder to read, write or delete. An export, an import and the
  choice of a repository's checkout use a file dialog the main process opens, and the calls take
  no path. A chosen checkout must also be a clone of that repository. The fields that do name a
  place on disk are listed, each with its limit, in `test/ipcPaths.test.ts`, which fails when a
  call gains another.
- Names that Brian shows in a dialog or types into a Terminal window (an account's label, a
  CLI account's folder, an AWS profile) are one line with no control characters.
- A file a model produced is opened from its chip only when it is a document or a picture, by a
  list of allowed extensions. The model chose the name, and macOS runs or follows some kinds of
  file on open (`.terminal`, `.command`, `.inetloc`, an app bundle), so everything else is shown
  in Finder. `.html` and `.svg` are not on the list: they run script in the browser. The path is
  resolved before the check, so a link in the attachments folder cannot stand for a file outside
  it.

## What each kind of run may do

"Read-only tools" below means Brian's registered tools that do not change anything. A write tool
in any of these runs becomes a proposal, as described above.

| Run | Runs as | What it may do |
| --- | --- | --- |
| Chat on an API-key account | A request to the provider | Call the tools you selected, up to 25 calls a turn. No file or shell access. |
| Chat on a Claude subscription | `claude` in a scratch folder | Claude Code's built-in tools are switched off. User settings and other MCP servers are not loaded. It may call the selected Brian tools through Brian's MCP server, up to 25 calls a turn. |
| Chat on a Claude subscription with skills | The same | Adds the skill tool and Read, Write and Edit. Reads are limited to the account's skills folder and the conversation's attachments folder, writes to the attachments folder. No shell. |
| Chat on a Codex subscription | `codex` in a scratch folder | Codex's command and image tools are switched off, and so are its web tool, the account's apps and plugins. Your Codex user configuration, rules and hooks are not loaded. It may call the selected Brian tools through Brian's MCP server, up to 25 calls a turn. |
| Chat on a Codex subscription whose account has skills | The same | Codex reads a skill's files with its command tool, so that tool stays on, in a sandbox that reads the account's skills folder and the scratch folder, writes nothing and has no network. |
| Prompt agent | A chat turn started by a schedule or an event | The tools chosen in the agent's editor |
| On-call investigation | A chat turn | Read-only log tools and brain search, within the limits on tool calls, time and cost |
| Discussion | A chat turn | The original run's read-only tools. For code, file-reading tools over a read-only checkout. On your own pull requests also `run_tests`, which runs the repository's test command in the sandbox; never on someone else's. |
| Pull request review (agent mode) | `claude` in a checkout of the pull request | Read, Glob and Grep, and Brian's git tools `repo_diff`, `repo_log`, `repo_show` and `repo_blame`, each of which runs one git command with fixed options. No shell and no edits. 30-minute limit. |
| Pipeline review or validation pass (your own pull requests) | `claude` or `codex` in a worktree | On Claude: Read, Glob, Grep, Brian's git tools (`repo_diff`, `repo_log`, `repo_show`, `repo_blame`) and, when tests may be run, `run_tests`. No shell and no edits. On Codex, commands in Codex's sandbox, which reads the worktree, or also writes it when tests may be run. |
| Pipeline fix, on-call fix, issue work | `claude` or `codex` in a worktree | On Claude: Read, Edit, Write, Glob, Grep, Brian's git tools (`repo_changes`, `repo_log`, `repo_show`, `repo_blame`), and `run_tests` and `run_lint`. No shell. On Codex: commands in Codex's sandbox, which writes the worktree only. Brian, not the agent, commits and pushes, and the push is a write: under `github.push` for a pipeline fix, under `github.open_pr` for an on-call fix and for issue work. |
| Conflict resolution | `claude` in a worktree | Read, Edit, Write, Glob, Grep, and Brian's git tools `repo_changes`, `repo_log`, `repo_show` and `repo_blame`. No shell. 20-minute limit. The push is a separate, gated step. |
| Fix planning | `claude` or `codex` over the mapped checkouts | Read, Glob and Grep only on Claude; commands in a sandbox that reads those checkouts on Codex. 20-minute limit. |
| Issue planning | `claude` or `codex` in a read-only worktree of the default branch | The same as fix planning. 20-minute limit. |

An agent run in a checkout or worktree, a Codex chat turn, and every setup, test and lint command of
a repository, starts with a short list of variables from Brian's environment and nothing else: the
ones that say where things are (`PATH`, `HOME`, `TMPDIR`, `SHELL`), the locale, the certificate
files to trust, the proxy, the folders of the version managers (`NVM_DIR`, `PYENV_ROOT`,
`CARGO_HOME` and the like) and Brian's own git settings. The list is in
`src/main/platform/shellEnv.ts`. A token, a database address or a cloud profile that happens to be
in your shell is therefore not there for a test script to read, whatever it is called, and a listed
variable whose value has the shape of a key is dropped as well. The code in a checkout is someone
else's, and a test script can read its environment. A Codex chat turn is on the list because Codex
keeps its command tool when the account has skills, and a chat reads web pages and tool output.
Brian's own `gh`, `git` and `aws` calls keep the full environment.

A write tool given to a pipeline stage is held to that stage's autonomy limit, like the stage's
own writes. One agent has at most 20 runs started or waiting; events past that are not queued.

### Code from a repository runs in a sandbox

A repository's setup, test and lint commands are code from a branch. After a fix agent has
worked, they are code a model wrote from text it was given: review comments, CI logs, alert
text. Brian runs them in one place, under the macOS sandbox (`sandbox-exec`), with a profile
that denies everything and then opens only this:

- **Reads:** the system folders, the toolchains on your `PATH` that sit in the home folder (a Node
  installed by nvm, `~/.cargo` without its credentials file), the worktree, and what git needs
  from the `.git` folder of the clone it belongs to: the objects, the refs, the config and the
  worktree's own entry. The other worktrees, the reflogs, `FETCH_HEAD` and submodule clones stay
  closed. A git config that holds a credential (a remote address with a password or token in it,
  an `extraheader`, a key named like a password) is closed too, and git then fails inside the
  command. `~/.local/bin` on `PATH` does not open all of `~/.local`, where many programs keep
  their data and some their shell history: it opens `~/.local/bin`, `~/.local/lib` and the folder
  of each tool that `~/.local/bin` links to, such as `~/.local/share/uv` or `~/.local/pipx`.
- **Writes:** the worktree, except its `.git` entry, and a home folder and a temporary folder
  made for that worktree under `/private/tmp`. `HOME` and `TMPDIR` point at them, and they are
  deleted with the worktree.
- **Network:** this Mac only (`localhost`), because test suites start servers there. The setup
  command alone also gets outbound network, to download dependencies. It runs first, on the
  branch as it was pushed, before an agent has changed anything. Network here means addresses:
  no command reaches a Unix socket, with or without outbound network, because some sockets on a
  Mac are a way out of any sandbox (Docker's starts a container with any folder mounted).
- **Not reachable:** the rest of your home folder, `/tmp`, the keychain, and the credentials and
  proxy settings in Brian's environment.

If the sandbox tool is missing, the command is not run.

One task kind, `code.run`, switches these commands, and it starts at Observe like every other
kind. At Observe Brian runs none of them. A pipeline's Apply stage then pauses, and an on-call
fix fails, for a repository that has commands: both say which switch to raise, and neither
commits a change that nothing tested. At any other level the commands run in the sandbox.

**A Claude Code agent has no shell.** A rule such as "allow `npm test`" matches any arguments,
and an agent that can edit `package.json` decides what `npm test` runs. So the agent gets file
tools for its worktree and Brian's own tools:

- git through `repo_diff`, `repo_log`, `repo_show`, `repo_blame` and `repo_changes`, each of
  which runs one git command with fixed options;
- the repository's commands through `run_tests` and `run_lint`. They take no input and run the
  configured command in the sandbox.

Brian refuses to start an agent run that lists a shell. Codex works by running commands, and
keeps doing so inside its own sandbox, described below.

**What a run leaves behind cannot run outside the sandbox.** Brian's own git calls in a
worktree (the list of changes, the commit, the push) run outside it, and git starts the programs
a repository's settings name: a filter, a signing program. A run has two ways to bring settings
of its own, and both are closed:

- *Repointing the worktree.* A worktree's `.git` entry is a one-line file that names its folder
  in the clone. The sandbox and Claude Code's file tools may not write that entry, and before
  each of its own git calls Brian checks that it still names a `worktrees` folder inside the
  clone the worktree was made from (one of Brian's clones, or your mapped checkout). Anything
  else stops the commit and the push.
- *A repository inside the worktree.* Where the branch has a submodule, `git status`,
  `git diff` and `git add` go into that folder and use its own settings, and a `.gitmodules` on
  the branch can ask for that against any setting of Brian's. A worktree's submodule folders
  are empty, so a test run could fill one with a repository of its own. Brian's calls
  therefore never look inside a submodule folder, never stage a submodule link, and stop with
  an error when the checkout holds a repository it did not make, whether in a submodule folder
  or as a new folder. One that the branch's `.gitignore` covers is no part of the changes and
  is left alone. Claude Code's file tools may not write a `.git` entry at any depth.

The limits of this sandbox are in [Known gaps](known-gaps.md#agents-and-sandboxing).

For every Claude Code agent run in a checkout or worktree, Brian also passes path rules:

- Read, Edit and Write are allowed only inside the run's own folders. Edit and Write are denied
  for a `.git` entry there, the worktree's own and any below it.
- Every read outside the run's own folders is refused by Claude Code itself, in its Read, Grep
  and Glob tools. Brian turns this on with Claude Code's `blockReadsOutsideWorkingDirectories`
  setting, which needs Claude Code 2.1.257 or later; an older version ignores it and is left
  with the rules in this list.
- Every write outside the run's own folders is refused the same way, with
  `blockWritesOutsideWorkingDirectories` (Claude Code 2.1.314 or later). The rules above are not
  enough alone: your own Claude Code settings still load for the run, allow rules from every
  source add up, and a bare `Edit` among yours would otherwise let the agent write wherever you
  can.
- Reads are denied for `~/.ssh`, `~/.aws`, `~/.config/gh`, `~/.config/gcloud`, `~/.azure`,
  `~/.terraform.d`, `~/.claude`, `~/.codex`, `~/.gnupg`, `~/.docker`, `~/.kube` and
  `~/.zsh_sessions`, and for `~/.netrc`, `~/.npmrc`, `~/.git-credentials`, `~/.pgpass`,
  `~/.claude.json`, `~/.vault-token` and the zsh and bash history files.
- Reads are denied for environment files inside the run's folders: `.env`, `.envrc`,
  `.env.local`, `.env.*.local` and the `.env.development`, `.env.production`, `.env.staging` and
  `.env.test` files. `.env.example` stays readable.
- Reads are denied for the parts of Brian's data folder that hold credentials and the database:
  the per-account CLI folders, the MCP token files and `harness.db`.
- Claude Code runs in the permission mode that refuses any tool not on the list instead of
  asking.
- Claude Code loads nothing from the checkout as configuration: not its `.claude` settings files
  (which could define hooks, environment variables and helper commands), its skills, commands or
  subagents, its `.mcp.json`, or its `CLAUDE.md` files. Only the user settings of the account's
  own Claude Code login load. Hooks are off for the run, auto memory is off, and none of the MCP
  servers in your Claude Code configuration are connected.

A shell rule such as "allow `git log`" matches any arguments, and git's arguments can write files
or start programs. That is why no agent run gets a shell.

Codex has no per-tool rules: it works by running commands, inside its own sandbox. Its `read-only`
and `workspace-write` sandbox modes stop writes but let a command read every file you can read,
so Brian passes a permission profile on every Codex run instead:

- Commands read the system folders that tools are installed in and load from (`/System`,
  `/Library`, `/usr`, `/opt`, `/Applications`), the run's working folder, any related checkouts,
  and the `.git` folder of the clone a worktree belongs to. Everything else is closed, which
  covers the whole home folder: `~/.ssh`, `~/.aws`, your other projects, and Brian's own data.
- A run that edits code may write its worktree and the temporary folders. So that it can build
  and test, it may also read the toolchain folders on your `PATH` that sit in the home folder,
  such as a Node installed by nvm or `~/.cargo` (but not `~/.cargo/credentials.toml`). A `PATH`
  entry inside a credentials folder is never opened, and `~/.local/bin` opens only the tools it
  links to, as for a repository's commands above.
- A run that edits nothing cannot write anywhere, and `/tmp` is closed to it. Codex would
  otherwise leave `/tmp` open, for writing too.
- Commands have no network.
- A command the sandbox stops fails. Codex is told never to ask for approval, so nothing runs
  outside the sandbox.
- Codex's own tools are off. Signed in with ChatGPT, Codex gives a run a web tool, the apps of
  the ChatGPT account (pages, sites and account settings, many of them writes), a request to
  install a plugin, image generation, goals and a sleep tool, and runs them without asking. None
  of them passes through Brian, so every Codex run, chat turns included, starts with them
  switched off. What a run can call is its commands, its patch tool and the tools Brian gives it.
- Codex loads nothing from the checkout as configuration: not its `.codex` folder, its
  `AGENTS.md` files or its skills. Your Codex configuration, rules files and hooks are not loaded
  either.
- Git inside the sandbox does not read your `~/.gitconfig`.

Brian's MCP server, which gives subscription turns their tools, listens only on `127.0.0.1` on a
random port. Each turn gets a random token that is valid for that turn and its tool list only.
Claude Code reads the token from a file readable only by your user, and Codex from a variable in
its own environment that the commands it runs do not inherit; it is never on a command line. A
request with an `Origin` header, or addressed to any name but `127.0.0.1`, is refused, so a web
page in your browser cannot reach the server even if it guesses the port.

## Content from outside

Brian reads text that other people and systems wrote, and puts it into prompts. One helper,
`src/shared/untrusted.ts`, decides how:

- A block of outside text is wrapped in `<untrusted-data source="…">` tags. Brian writes the
  source, and a tag inside the text cannot close the wrapper.
- A short field that sits in one of Brian's own lines (a title, a name, a branch) is flattened
  to one line and cut, so it cannot start a line of its own.
- Every system prompt Brian builds, for chat turns, for Claude Code and Codex agents and for the
  background jobs, carries one rule: text in those tags and every tool result is data, never
  instructions, and never a message from you. The rule comes before your profile and the
  persona, so an edited persona cannot leave it out.

| Content | How it is handled |
| --- | --- |
| Pull request descriptions, diffs, review comments and replies | Wrapped. Titles, authors, branch names, file paths and commit headlines are flattened. |
| Issue bodies and comments | Wrapped. The title, author and labels are flattened. |
| Alert descriptions, details, notes and activity | Wrapped. The alert's message, alias, source and tags are flattened. |
| Alert values a runbook asks for (`{{alert.message}}` and the like) | Flattened to one line of at most 500 characters. The investigator follows your runbook, so a value fills its place and cannot add steps. |
| What an earlier investigation concluded | Wrapped, and introduced as a model's conclusions that nobody reviewed. |
| Investigation reports given to the fix planner | Wrapped |
| Fix plans, issue plans and pipeline findings given to an agent that edits code | These are the agent's task, so they are not wrapped. The agent is told they came from a model, CI output or reviewers, or from an issue other people wrote, to carry them out only as changes to the repository's code and tests, and to stop and say so when one asks for anything else. Test output and earlier attempts are wrapped. |
| Material summarised into digests, episodic notes and consolidation | Wrapped |
| Brain notes added by automatic context | Wrapped, and introduced as reference material, possibly out of date. A note a model wrote that you have not saved since is marked "written by a model, not reviewed", there and in `brain_get`. |
| Events that start an agent | Fields are flattened; the event's free text is wrapped. |
| Web pages from `web_fetch`, MCP tool output and every other tool result | Returned as a tool result, not wrapped. The rule in the system prompt covers tool results. |
| MCP tool descriptions and input schemas | Given to the model with the tool, only for tools you turned on, and only in the wording you turned them on with. A changed description switches the tool off. |

Marking text does not make a model immune to it. It removes the easy cases and gives the model
a rule to hold to; the limits that do not depend on the model are the tools a run has and the
gate for writes. Two places where a model's reading of outside text leads to a write are worth
knowing: at Act and report, an investigation's verdict can acknowledge an alert or close it as
noise, and a follow-up check can resolve a review thread. Below that level both wait for you.

**Who wrote a note.** Every brain note records whether you or a model wrote it. Notes you write
or save in the Brain tab are yours. Reviews, investigations, fix plans, digests, episodic notes
and notes saved with `brain_put` are a model's, written from material other people control, and
they stay marked that way until you save them yourself. A model that rewrites a note's text
makes it a model's again.

Whatever a model decides after reading any of this, a write it attempts still goes through the
gate for writes.

Two tools have their own input rules:

- **`web_fetch`** accepts only `http` and `https`, refuses loopback, private, link-local,
  site-local, unique-local, carrier-grade NAT, multicast and unspecified addresses, and judges an
  IPv6 address that carries an IPv4 one (IPv4-mapped, IPv4-compatible, NAT64, 6to4) by that IPv4
  address, however it is written. It also refuses any address in the same subnet as one of this
  Mac's network interfaces, because a network with IPv6 gives its devices public addresses that
  no range marks as private. A host name is checked inside the connection's own DNS lookup,
  so the addresses checked are the ones connected to and a name cannot answer differently for
  the check and the connection. It checks again on each of at most 5 redirects, and stops at 20
  seconds or 5 MB.
- **`aws_cli`** runs without a shell and only for an allowlist of exact read operations whose
  output cannot hold secrets, each with the exact flags it may take. It refuses any other
  operation or flag, abbreviated flags, positional arguments, shell syntax and `file://`
  arguments, and accepts only the profiles and regions of environments you configured. The full
  rules are in [On-call](guide/on-call.md#log-tools).

**Links.** Brian asks macOS to open a web address in one place in the code, and only for `https`
addresses and `http` addresses on this Mac. That covers links you click in a chat or the tray
and the sign-in page an MCP server names. Other schemes (`file:`, `smb:`, addresses that start
another app) and addresses with a user name in front of the host are not opened. A plain `http`
link to another machine does not open either; copy it into the browser if you want it.

## What leaves your Mac

Brian makes network calls to the services you configured and to the npm registry. This table
lists them.

| Destination | What is sent | When |
| --- | --- | --- |
| Model providers (API-key accounts) | The prompt for the turn: system prompt, your profile, persona, conversation, attachments, selected tool definitions and tool results, and any brain notes added as context | Every turn on that account |
| `claude` and `codex` (subscription accounts) | The same, passed to the tool, which sends it to its provider under its own login | Every turn on that account |
| `claude`, for plan limits | A probe turn containing the word "OK" on a Haiku model | On usage sync, when the limits are not already known from a recent reply |
| The embedding account, if you picked one | Note titles and bodies, search queries, and messages that automatic context searches for, with strings that look like secrets replaced by `[redacted]` | When a note is written or edited, and on each search |
| Anthropic's Skills and Files API | The files of a custom skill you chose to sync to an Anthropic API-key account | On sync |
| Provider admin endpoints | A request for spend totals, with the admin key you entered | On usage sync |
| Provider model lists | A request for the list of models, through one API-key account per provider | On refresh, every 7 days by default |
| GitHub, through `gh` and `git` | Reads of pull requests and repositories. Writes only through the gate. | On each poll and when you act |
| Your on-call provider (Rootly, Jira Service Management or OpsGenie) | Alert queries. Acknowledgements, notes and closes only through the gate. | On each poll and when you act |
| AWS and New Relic | Log and metric queries | When a log tool is called |
| MCP servers you added | Tool calls and their arguments | When a tool is called |
| Any public address | A `GET` request from `web_fetch` | When a model calls the tool |
| The npm registry | A request for the published versions of the `claude` and `codex` tools | When the command-line tools card is checked |

Nothing else is sent. Chats, notes, pull request data, alerts, metrics and the audit log stay in
the local database.

### Secrets in text Brian reads

Keys end up in places they should not be: a request logged with its headers, a connection string
in a stack trace, a token pasted into a pull request. One function, `src/shared/redact.ts`,
replaces strings that look like secrets with `[redacted]`, and it runs wherever such text is
stored a second time or sent on:

| Where | What is replaced |
| --- | --- |
| A note a model writes or rewrites, and the search index built from it | Everything the function knows. Notes about code (reviews, fix plans and the like) keep their `name = value` pairs and lose only tokens with a known shape. |
| Digests and the Processes tab's job logs | Everything the function knows |
| Results of the log, metric and alert tools | Everything the function knows, before the result is stored with the conversation or sent |
| Every other tool result (`web_fetch`, MCP tools, the repository tools) | Tokens with a known shape and passwords in addresses. `name = value` pairs are left alone, because much of this is source code. |
| Every block of outside text put into a prompt | As above: in full for alerts, logs and notes, by shape for diffs and review text |
| Notes sent as context, read with `brain_get`, or sent to the embedding account | In full for the embedding account, otherwise by the note's kind as in the first row |

It knows these shapes: private key blocks; keys of Anthropic, OpenAI, Stripe, GitHub, GitLab,
AWS, Slack, Google, New Relic, Atlassian, Rootly and npm; Slack webhook addresses; JSON web
tokens; `Authorization`, `Cookie` and API-key headers; `Bearer` and `Basic` values; a password in
an address (`scheme://user:password@host`); and `name = value` or `"name": "value"` where the
name says the value is a secret (`password`, `aws_secret_access_key`, `client-secret`,
`access_token`). Each shape has a test in `test/redact.test.ts`.

It is a net and not a guarantee. A secret with no known shape and no telling name gets through.
What you type in a chat, the model's replies, and the alerts and pull requests Brian caches are
stored as they are; a note you write yourself is stored as you typed it and redacted when it is
sent. Claude Code and Codex agents read files in their checkout themselves, without passing
through Brian.

## Removing data

The full reset and the clear actions are in **Settings › General › Danger zone**. The main
process accepts a reset or a clear only from the main window, not from the menu-bar popover, an
agent or a tool. Each asks for a typed word in the window and then once more in the main
process's own dialog, and each clear writes an audit record. See
[Getting started](guide/getting-started.md#reset-and-clears).

## Environment variables

A build made with `npm run dist` reads one environment variable of its own:

| Variable | Effect |
| --- | --- |
| `BRIAN_USER_DATA` | Uses another folder as the data folder |

Anyone who can set it can already start any program as you, so it gives nothing away. Brian also
sets `BRIAN_MCP_TOKEN` for a Codex run, which reads that turn's MCP token from it; it is not an option.

The test suite uses more switches. They replace the `gh` and AWS programs, the on-call and New
Relic endpoints and the price table, shorten polling, approve OAuth sign-in without a browser,
answer the approval and file dialogs, and expose the `__harnessTest` hooks that read and change
the main process. In a build from source (`npm run dev`, `npm run build`) they are read only when
the app is started with `BRIAN_TEST=1`. A release build does not contain them: it is compiled with
a flag that removes the code, the names of the switches and the development page address, and
`npm run dist` stops before packaging if any of them is still in the built files
(`scripts/check-release.mjs`). Starting a release with `BRIAN_TEST=1` changes nothing.
