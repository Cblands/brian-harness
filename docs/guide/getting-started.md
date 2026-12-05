# Getting started

This page takes you from a built app to a working setup: the setup wizard, the layout of the
window, the command-line tools Brian relies on, where your data is stored, and how to share,
clear or reset it. To build and start the app, follow
[Build and run](../../README.md#build-and-run) in the README first.

Brian runs on macOS only. Nothing personal ships with it: every path comes from the operating
system, and you add your own credentials.

## Command-line tools Brian looks for

Brian does not bundle the vendors' command-line tools. It runs the ones you have installed, and
each one unlocks a set of features. None is needed to launch the app.

| Tool | Used for | Install |
| --- | --- | --- |
| Claude Code (`claude`) | Claude subscription accounts: chat, agent reviews, conflict resolution, pipeline fixes, on-call fixes | `brew install --cask claude-code@latest` |
| Codex (`codex`) | ChatGPT subscription accounts: chat, pipeline reviews and fixes, on-call fixes | `brew install codex` |
| GitHub CLI (`gh`) | Everything on the PRs tab, pipelines and fix pull requests. Sign in with `gh auth login` (scopes `repo` and `read:org`). | `brew install gh` |
| Git (`git`) | Clones, worktrees, conflict resolution, pushes | `xcode-select --install` |
| AWS CLI v2 (`aws`), optional | The first choice of log source for on-call investigations | See AWS's install instructions |

Brian finds these through your login shell's `PATH`, which can differ from the `PATH` of a
terminal window. If you only use API keys and do not need pull requests, you can skip all of them.

### The command-line tools card

**Settings › General › Command-line tools** lists Claude Code, Codex, the GitHub CLI and Git as
Brian resolves them: the exact binary, where it links to, its version, a copyable update command
(`brew upgrade …` for Homebrew installs) and the newest published versions.

- When a recent run failed because a tool was too old for the chosen model, the tool is flagged
  until you update it.
- Claude Code has two release channels. Homebrew's `claude-code` cask follows the *stable*
  channel, which can trail new releases by a week or more; `claude-code@latest` follows *latest*.
  When stable is older than a model needs, the card suggests switching casks
  (`brew uninstall --cask claude-code && brew install --cask claude-code@latest`). Your logins
  are kept.
- The card is read-only. Brian never updates tools itself.
- To show the newest versions, Brian reads the public npm dist-tags for Claude Code and Codex. No
  data about you is sent.

## The setup wizard

On a first run (no accounts, and no start choice made yet) Brian opens a setup wizard that fills
the window. It has a step list with a progress marker on the left and one decision per step.
**Back**, **Skip for now** and **Continue** move between steps, and **Finish setup** at the top
right leaves at any point. Each step has a collapsed "Why this matters" note. Where a step
connects to something, a **Test** button reports the result in plain words. A failed test never
blocks you from continuing.

| Step | What you do |
| --- | --- |
| Welcome | Read what Brian does. Brian only reads until you raise a dial, and credentials are encrypted. |
| Fresh or import | Choose once: start with every [task kind](autonomy.md) at Observe, or import a teammate's settings file. |
| Connect a model | Brian detects `claude` and `codex`. **Use my Claude Code login** or **Use my Codex login** creates an account on the tool's existing login. **Add an API key** covers Anthropic, OpenAI and compatible providers. If a tool is missing, the step shows the install command and a **Re-detect** button. The test sends one short turn ("Reply with OK") on the account's cheapest model and shows the model, the account and the cost. |
| Second account | Add another account of the same provider so a turn can move to it when the first hits a usage limit. |
| GitHub | Checks your `gh` login and shows the command to run if you are signed out. Pick teams, starred people and owners; pull requests from bots are off. The test runs one pull request search. |
| On-call | Choose Rootly, Jira Service Management or OpsGenie, enter credentials and test the alert query. The step explains that Brian acts on alerts only while you are on call. |
| Logs | Tick profiles from `~/.aws/config` and give each a label; the region comes from the profile. An expired profile shows its `aws sso login` command. Enter a New Relic key and account ids. The test checks each source. |
| Autonomy | The dial is explained on one example. Four task kinds that people raise first are offered, and Brian asks in its own dialog before it raises one. Nothing else is raised. |
| Notifications | Set quiet hours. Banners and the menu-bar count are explained. |
| Done | A checklist of what is connected, with **Set up later** links for the rest. |

How the wizard behaves:

- Progress is saved, so quitting resumes at the same step.
- The wizard opens by itself on a first run and whenever a started setup is not finished.
- Until setup is finished, the Inbox shows one line, "Setup is N of 10 steps done", with a link
  to continue. The line also stays if you finish with every step skipped.
- **Settings › General › Run setup again** reopens the wizard at step 1 with your current
  settings filled in.
- The wizard never changes an autonomy level by itself. The four kinds it offers are saving brain
  notes (`brain.write`, to Act and report), posting pull request reviews
  (`github.pr_review_post`), posting follow-up replies (`github.thread_reply`) and replying to and
  resolving comments on your own pull requests (`github.comment_actions`), the last three to Act
  with approval.

## The window

The sidebar lists the pages: Inbox, Chat, Agents, PRs, On-call, Processes, Brain, Search, Usage,
Metrics, Personas and Settings. Badges on Inbox, On-call and Processes count what needs you and
what is running.

- **Title bar.** The full-width bar at the top is a drag area, so you can move the window from
  anywhere along it.
- **Status bar.** A bar along the bottom shows the version and build time, so a running Brian
  always says which build it is.
- **Appearance.** An Auto, Light or Dark switch sits in the sidebar and in **Settings › General**.
  The main window, the menu-bar popover and native controls all follow it.
- **Menu-bar icon.** A small speech-bubble icon shows the number of attention items. Click it for
  a compact inbox; right-click for **Open Brian** and **Quit**. See [Inbox](inbox.md).
- **Shortcuts.** Command-K opens Search and Command-N opens Chat.
- **Renaming.** Click the name of an account or provider to rename it. Enter saves and Escape
  cancels.
- **Markdown.** Replies, reviews and notes render headings, lists, code blocks, tables, bold,
  inline code and links. Raw HTML is never rendered.

## Where your data is stored

Everything Brian stores is in `~/Library/Application Support/Brian/`:

| Path | Contents |
| --- | --- |
| `harness.db` | The SQLite database: settings, chats, pull requests, alerts, brain notes, metrics, the audit log, and encrypted credentials |
| `claude-accounts/`, `codex-accounts/` | One configuration folder per subscription account that Brian created with its own login |
| `repos/` | Brian's own partial clones of repositories it needed to read |
| `worktrees/` | Temporary checkouts for reviews, conflict resolutions and fixes |
| `attachments/` | Files that skills produced, one folder per conversation |

**Settings › General › Data** shows the folder and has an **Open data folder** button. To run
against a separate folder, start Brian with `BRIAN_USER_DATA=/some/dir`. Development builds and
packaged builds use the same folder. Nothing is read from any other location, and there is no
import of data from older versions.

## How long history is kept

**Settings › General › History** sets how long Brian keeps three things: the activity events
behind the Metrics view, the usage and cost records behind the Usage view, and the records of
finished agent and pipeline runs. Anything older is deleted, shortly after Brian starts and once a
day while it runs. The choices are 90 days, 1 year (the default), 2 years and Forever. The current
calendar month is kept whatever the period, because a monthly budget adds it up. When the Mac's
clock is more than a week past the last clean-up (it was off for a while, or its date is wrong),
that clean-up is skipped and the next one, a day later, does the work.

Chats, brain notes, pull requests, alerts and their investigations, proposals and the audit log
are never deleted this way. A run that is still going, or that still has a row in the Inbox, is
kept however old it is.

Choosing a shorter period deletes the older history at once and cannot be undone, so Brian asks
before it does. Two things to know: the cost shown on a chat is read from its usage records, so
a chat older than the period shows no cost; and the database file does not get smaller after a
clean-up, it stops growing.

## Sharing your setup

**Settings › General › Share setup** exports and imports a JSON file (format `brian-config`).

- **Export config** writes providers, models and prices, personas, account names and the autonomy
  level of every task kind. It contains no keys, logins, chats or usage.
- **Import config** reads the file and first shows, in Brian's own dialog, what it would change:
  new providers and where their requests go, a new address for a provider you already have (your
  API keys for it would be sent there), personas whose instructions it replaces, accounts, and
  autonomy levels. Nothing is written before you say yes. The import merges by id. Levels the
  file lowers come with it; levels it would raise are a second question, and **Keep as
  they are** there imports everything else. Imported accounts need their own credentials.

## Reset and clears

**Settings › General › Danger zone** holds four clears and a full reset. They exist only on that
page. They cannot be triggered from the menu-bar popover, from an agent or from a tool.

### Lighter clears

Each clear asks you to type `CLEAR`, runs as one database transaction and writes one row to the
audit log. None can be undone, and a settings export holds none of what they remove.

| Clear | Removes | Keeps |
| --- | --- | --- |
| Forget all credentials | Every stored API key and admin key, MCP sign-ins and secret values, on-call and New Relic keys, and the isolated subscription logins Brian made (each is signed out with the tool, then its folder is deleted) | Accounts (they show as needing credentials or a login). A login of your own that an account uses, the tool's existing login or a folder you named, is not touched. MCP servers disconnect. |
| Clear the brain | Every brain note, including the documents of reviews, investigations and reports, plus embeddings, digests and profile suggestions | The profile text, the review and alert records (without their documents), settings |
| Clear chat history | Every conversation and message, including agent, discussion and on-call chats | Usage and cost records. Links from reviews, alerts and agent runs to their chats go empty. Refused while a turn is running. |
| Clear metrics and audit log | The activity log behind the Metrics page and every audit row | Everything else. The clear itself writes one new audit row. |

### Reset Brian completely

A full reset takes two dialogs.

1. The first lists what is deleted and what is not touched, and offers **Export config first**.
   - Deleted: the database (chats, pull requests, alerts, the brain, metrics and the audit log),
     stored keys and tokens, the Claude Code and Codex logins Brian created, attachments,
     worktrees and clones in the data folder, and all settings.
   - Not touched: anything on GitHub, Rootly, OpsGenie or Jira, your own `~/.claude` and
     `~/.codex` logins, and repositories outside the data folder.
2. The second asks you to type `RESET`. **Reset and restart** unlocks only when the word matches
   and five seconds have passed.

Brian then writes a marker file in the data folder, stops running jobs and subprocesses, closes
the database and restarts. The next start empties the folder before anything opens it and
continues into a fresh database and the setup wizard.

The folder is emptied only when the marker names it and it is either inside the macOS
application-data folder or the folder set with `BRIAN_USER_DATA`. It is never emptied when it is
your home folder or contains it, a filesystem root, the application-data folder itself or a
symbolic link. In those cases the marker is deleted and nothing else is touched. Links inside the
folder are removed, never followed.

## Next steps

- Add or adjust accounts: [Providers and accounts](providers-and-accounts.md).
- Decide what Brian may write: [Autonomy](autonomy.md).
- Start using it: [Chat](chat.md), [Pull requests](pull-requests.md), [On-call](on-call.md).
