# Brian

Brian is a macOS desktop app that puts your AI model accounts, your pull requests and your on-call
alerts in one place, and does the routine work on them for you. It chats with any model across
several providers and accounts, reviews pull requests on your machine, investigates alerts against
your logs and runbooks, and brings whatever needs a decision from you to a single inbox. Everything
runs locally: your data stays in a SQLite database on your Mac, and Brian changes nothing outside
it unless you have allowed that kind of action.

![The inbox, Brian's home screen](docs/images/inbox.png)

## What it does

- **Chat across providers and accounts.** Anthropic, OpenAI and any OpenAI- or Anthropic-compatible
  provider, through API keys or through your Claude Code and Codex subscriptions. You can switch
  account and model on every turn, and Brian moves to the next account when one reaches its limit.
- **Usage and budgets.** Tokens and cost per account and model, plan limits for subscription
  accounts, and budgets that stop an account before it overspends.
- **One inbox.** Items that need you are counted in the menu bar; everything else is listed as
  activity. Pull requests get one row each, and you can mute sources or set quiet hours.
- **Pull requests.** Your open PRs and review requests, with reviews drafted locally: from the diff
  alone, or by an agent that reads the code in a read-only checkout. Brian also answers review
  comments, resolves merge conflicts, and follows up on reviews you have posted.
- **Pipelines for your own PRs.** Review, validate with a second model, fix, run the tests, push,
  wait for CI and handle comments, stopping at "ready to merge". Merging is left to you.
- **Issues.** Pick a GitHub issue: an agent plans the change, a coding agent makes it in a fresh
  checkout, the tests run, and a draft PR waits for your approval.
- **On-call.** Alerts from OpsGenie, Jira Service Management or Rootly arrive already investigated
  against your runbooks, CloudWatch and New Relic. Brian can acknowledge alerts while you are on
  call, group lookalike alerts into one incident, and plan a fix as a draft PR.
- **Agents.** A prompt with a persona, model and tools that runs on a schedule, on a PR event or on
  an alert.
- **Tools, MCP and skills.** Built-in tools, Brian's own MCP server for command-line agents,
  external MCP servers (with OAuth), and skills written once and synced to every account kind.
- **A memory.** Notes, hybrid keyword and vector search, automatic context for chats, digests of
  past work, and a morning brief and end-of-day report.

| | |
| --- | --- |
| ![Pull requests](docs/images/pull-requests.png) | ![An investigated alert](docs/images/on-call.png) |
| ![Chat](docs/images/chat.png) | ![The autonomy dial](docs/images/autonomy.png) |

The screenshots show the test suite's invented data.

## Build and run

Brian is built from source. There is no download, and the app is not signed or notarised.

You need:

- macOS on Apple Silicon or Intel;
- Node 22.22.2 or a later 22.x, Node 24.15.0 or a later 24.x, or Node 26 and up (`.nvmrc` pins
  Node 24);
- the Xcode Command Line Tools (`xcode-select --install`), which compile the SQLite module.

Clone this repository, then, from its folder:

```sh
nvm use            # optional: switches to the Node version in .nvmrc
npm install        # also rebuilds better-sqlite3 for Electron
npm run dev        # runs the app with hot reload
```

Electron downloads its own binary the first time it runs, not during `npm install`, so the first
`npm run dev` or `npm test` takes a little longer and needs a network connection.

Other ways to run it:

```sh
npm run build && npm start   # a production build, run from the terminal
npm run dist                 # bumps the minor version, then builds an unsigned Brian.app and DMG in dist/
```

Brian opens on a setup wizard that connects a model, GitHub, on-call and logs. Every step can be
skipped and reopened later from **Settings › General**. The
[getting started guide](docs/guide/getting-started.md) walks through it.

Brian keeps its data in `~/Library/Application Support/Brian/`. API keys and tokens are encrypted
with a key held in the macOS Keychain. To try Brian without touching that folder, point it at
another one: `BRIAN_USER_DATA=/some/empty/dir npm run dev`.

Some features use command-line tools that you install and log in to yourself. Brian works without
them and tells you which feature is waiting for which tool.

| Tool | Used for |
| --- | --- |
| `gh` | Everything on GitHub: pull requests, reviews, pipelines |
| `claude` | Claude subscription accounts, agent reviews, conflict resolution, fixes |
| `codex` | ChatGPT subscription accounts |
| `aws` | CloudWatch queries during investigations |

## Test

```sh
npm run typecheck
npm run lint
npm test           # unit tests, run under Electron's Node
npm run smoke      # builds the app and drives it end to end against local fake servers
```

The smoke suite uses throwaway profiles and makes no model calls unless you ask for them. The
[testing guide](docs/testing.md) describes each mode.

## How much Brian does on its own

Every action that changes something outside Brian (posting a review, pushing a branch, merging,
acknowledging an alert) belongs to a task kind, and each task kind has its own setting on the
autonomy dial: **Observe** (read only), **Propose** (draft the action for you to read), **Act with
approval** (run it once you approve) or **Act and report** (run it and tell you afterwards). A new
install starts with every task kind at Observe, so Brian only reads until you turn a dial up.
Approved and automatic actions are recorded in an audit log. The
[autonomy guide](docs/guide/autonomy.md) and the [security model](docs/security.md) have the
details.

## Documentation

- [Guide](docs/guide/README.md): how to use each part of the app.
- [Architecture](docs/architecture.md): how the code is organised and how the pieces fit.
- [Testing](docs/testing.md): unit tests and the smoke suite.
- [Security model](docs/security.md): the threat model, what runs where, and what each agent is
  allowed to do. To report a security problem, see [SECURITY.md](SECURITY.md).
- [Decision log](docs/decisions.md): the choices that shaped the app, with their reasons.
- [Design documents](docs/design/README.md): the plan and briefs written before each stage.
- [Known gaps](docs/known-gaps.md) and [roadmap](docs/roadmap.md).
- [Changelog](CHANGELOG.md).

## Status and licence

Brian is at version 0.11.0 and is used daily by its author. It is a personal project: expect rough
edges, and check the [known gaps](docs/known-gaps.md) before relying on a feature.

Brian is released under the [MIT licence](LICENSE).
