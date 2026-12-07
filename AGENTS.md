# Brian

Brian is a local macOS desktop app (Electron, React, TypeScript, SQLite) that chats with AI models
across providers and accounts, reviews pull requests, runs agents and PR pipelines, and
investigates on-call alerts. Everything that needs a human lands in one inbox, and every write to
an outside system is gated by a per-action autonomy level.

Detail: [docs/architecture.md](docs/architecture.md) (how the code is put together),
[docs/testing.md](docs/testing.md) (how to test), [docs/decisions.md](docs/decisions.md) (terms and
the reasons behind the design).

## Commands

```sh
npm install                    # Node >= 22.12 (see .nvmrc); postinstall rebuilds native modules
npm run dev                    # run the app in development
npm run build                  # build to out/
npm run typecheck              # tsc for main/preload and for the renderer
npm run lint                   # ESLint and a Prettier check
npm test                       # unit tests (vitest, under Electron's Node)
npm test -- test/db.test.ts    # one test file
npm run smoke                  # build, then the end-to-end suite (opens windows)
npm run smoke -- --oncall      # the suite plus one area; flags are in docs/testing.md
```

Electron downloads its binary the first time it runs, not during install
(`node node_modules/electron/install.js` fetches it ahead of time). better-sqlite3 is built for
Electron by `npm run rebuild` (the postinstall step); run it again if the module fails to load.

## Layout

```
src/main/index.ts      entry; startup wiring, windows and tray are in src/main/app/
src/main/platform/     subprocesses, push bus, shell PATH, git, monitor scheduler
src/main/db/           db.ts (open, migrate, seed), migrations/, repos/ (all SQL, by feature)
src/main/ipc/          channel registration and handlers/ (one file per area)
src/main/backends/     model backends: Anthropic and OpenAI APIs, claude and codex CLIs
src/main/chat/         orchestrator: account choice, failover, usage, context trimming
src/main/autonomy/     the autonomy dial and the proposals queue
src/main/jobs/         background jobs shown in the Processes tab
src/main/tools/, mcp/  tool registry, Brian's MCP server and bridge, external MCP client
src/main/github/, code/, pipeline/    PR monitor, reviews, worktree agents, PR pipelines
src/main/oncall/       alert monitor, investigations, fixes; providers/ and logs/
src/main/brain/        notes, embeddings, hybrid search, digests, consolidation
src/main/{providers,usage,inbox,agents,skills,discussions,metrics,retention,setup,personas,lib}/
src/preload/           exposes window.harness (invoke, on)
src/renderer/src/      React UI: views/, components/, stores/ (zustand), api.ts
src/shared/            types/, ipc/ (the typed channel contract), per-feature modules
test/, e2e/            unit tests (helpers/, fixtures/); smoke suite and fakes/
```

## Rules that are easy to break

- **Migrations are append-only.** Never edit an existing file in `src/main/db/migrations/`; their
  hashes are checked. Add a new numbered file, append it to `MIGRATIONS` in `src/main/db/db.ts`,
  and update the expected `user_version` in `test/db.test.ts`.
- **Add a feature as its own files**: its own repository, IPC schema, handler and wiring files,
  registered in the composing `index.ts`. Do not grow shared files with feature logic.
- **Every write to an outside system goes through a task kind and the proposals queue.** Register
  an executor and call `Proposals.propose`; never call a write method directly from a handler,
  tool or agent. New task kinds default to Observe.
- **A repository's command runs only through `WorktreeAgent.runCommand`,** which sandboxes it
  and honours `code.run`. Never spawn one directly, and never give an agent run a shell: agents
  get file tools and Brian's own tools (`src/main/pipeline/tools.ts`).
- **No secrets, personal paths, user names or real organisation names** in code, tests or docs
  (`test/portability.test.ts` enforces part of this). Use invented names such as `acme/web`.
  Secrets are stored only through the secrets store.
- **The renderer reaches the main process only through the typed, zod-validated IPC contract**
  (`src/shared/ipc/`). Unit tests cannot import `electron`, so services take interfaces instead.
- **Renderer text and `data-testid` values are relied on by the smoke suite.** Search `e2e/` before
  renaming a button, tab or test id.
- **Test switches (`BRIAN_*` variables) must only work when `BRIAN_TEST=1`.** Read them with
  `testEnv()` or `testing()` from `src/main/platform/testMode.ts`, never from `process.env`; a
  release build compiles them out.

## Code Review Rules

For a reviewer of a pull request. Flag these first; each one breaks a limit the app depends on.

### Limits on what Brian can do

- A write to an outside system (GitHub, an alert provider, an MCP server) that does not go through
  a task kind and `Proposals.propose`, or a new task kind that does not start at Observe.
- A repository's command started any other way than `WorktreeAgent.runCommand`, or an agent run
  that is given a shell.
- Text from outside (a pull request, an alert, a log line, a web page, an MCP result, a model's
  answer) used as a path, a command argument, an address or a git ref without being checked.
- A subprocess started without the environment from `src/main/platform/shellEnv.ts`, or git run
  without `src/main/platform/git.ts`.
- A `BRIAN_*` switch read from `process.env` instead of `testEnv()` or `testing()`.
- A secret, a personal path, a user name or a real organisation name in code, tests or docs.

### Data and contracts

- An existing file in `src/main/db/migrations/` changed, or a new migration without its entry in
  `MIGRATIONS`, its hash line and the new `user_version` in `test/db.test.ts`.
- A call from the renderer to the main process outside `src/shared/ipc/`, or a channel whose
  payload has no zod schema.

### Tests

- Renderer text or a `data-testid` renamed while `e2e/` still looks for the old one.
- A change to one of the limits above with no test that fails without it.

## Style and commits

- Prettier-formatted TypeScript: single quotes, semicolons, lines up to 160 columns. Markdown
  prose is wrapped by hand at about 100 columns.
- Conventional Commits (`feat:`, `fix:`, `docs:`, `refactor:`, `test:`, `chore:`), with a body that
  explains why the change was made.
- Before committing, run `npm run typecheck`, `npm run lint` and `npm test`, and the relevant smoke
  area when a change touches the user interface, IPC or startup.
