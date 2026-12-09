# Phase 6, first part (2026-12-07) — code work from a GitHub issue

_Written 2026-12-07. The decisions at the end were taken on 2026-12-08, before the build._

The roadmap's phase 6 describes code work that starts from a Jira ticket. Build it for GitHub
issues first: `gh` is already signed in, so no new credential or server is needed. Jira stays on
the roadmap.

## What the owner gets

Pick a GitHub issue. Brian reads it and writes a short plan. On the owner's go it makes the change
in a worktree of the repository, runs the repository's tests, commits, and puts a proposal in the
Inbox: "Push branch `issue/123-…` and open a draft pull request". Approving it pushes the branch
and opens the pull request, which then shows in the PRs tab like any other and can go through a
pipeline. Nothing reaches GitHub before that approval.

## What exists to build on

The on-call fix flow (`src/main/oncall/fixer.ts`) does most of this for alerts: a read-only
planning run, an implementing run with file tools and the sandboxed test and lint commands, a
commit, and a `github.open_pr` proposal whose executor pushes a new branch (never forced) and
opens a draft pull request.

- `WorktreeAgent`: `detachedWorktree`, `run`, `runCommand`, `canRunCode`, `changedFiles`,
  `commitAll`, `showHead`, `pushNewBranch`, `remove`.
- `GhClient.createPr` and `defaultBranch`; the repositories in **Settings › Repos** with their
  setup, test and lint commands.
- Proposals, the audit log, jobs, brain notes, the `code.run` gate and the sandbox.

Missing:

- Nothing reads GitHub issues. `GhClient` has no issue method.
- The implement, test, commit and open-PR steps are private to the fixer and tied to alerts.
- The `github.open_pr` executor only understands a fix of an alert.
- A table, repository, IPC area, view and settings for issue work.
- The metrics `ticket_picked_up` and `pr_opened` are declared and never recorded.

## Design

**Trigger.** By hand first: an **Issues** tab lists the open issues assigned to the owner in the
repositories of **Settings › Repos**, and takes a pasted issue link for any other. Automatic
pick-up is the last stage and optional.

**Two steps, like a fix.**

1. _Plan_ (read-only agent, default branch, up to 20 minutes): which files, what change, how it
   will be checked, or "cannot do this, because…" with the question it would ask the reporter.
   Saved as a brain note; an Inbox row says the plan is ready.
2. _Implement_ (the owner's click): the worktree is made from the default branch; the setup
   command runs (the only step with network); the agent gets file tools and Brian's `run_tests`
   and `run_lint` tools, no shell; the tests must pass; lint is reported. Then the commit, a
   report note with the diff, and the proposal.

A switch, off by default, implements straight after a plan without waiting. The proposal still
waits.

**The pull request.** Branch `issue/<number>-<slug>-<id>`, base the repository's default branch,
body with what changed, how it was checked and `Closes #<number>`. Opened as a draft, as fixes are.
A pipeline with auto-start begins when it is marked ready, which is existing behaviour. After
opening, Brian polls GitHub once so the pull request appears without waiting for the next poll.

**No comments on the issue in the first version.** GitHub links the pull request to the issue from
`Closes #n`. Asking the reporter a question would be a new write (`github.issue_comment`, at
Observe) and can come later.

**The issue is text from outside.** On a public repository anyone can write one, and this run has
write tools. What holds:

- The title and labels are flattened to one line; the body and comments are wrapped as untrusted
  data. The system prompt carries the usual rule.
- The agent has no shell. Commands run in the sandbox with no network. It cannot commit, push or
  open anything; Brian does those, and only the commit a person approved is pushed.
- The proposal's preview shows the files changed and the test result; the report note has the
  whole diff.
- Automatic pick-up only takes issues _assigned to the owner_ in repositories they listed. A
  stranger can write an issue but cannot assign it.
- The hostile-content smoke area gets an issue part.

**Storage.** Migration 046, table `issue_work`: repository, issue number, a copy of the issue as
read, status (`planning`, `planned`, `no_plan`, `implementing`, `committed`, `opened`,
`no_change`, `failed`, `stopped`), plan and report note ids, base, branch, commit, worktree, pull
request address, cost, error, how it was started. One running piece of work per issue.

**Shared code instead of a copy.** The implement, test, commit and push-and-open steps move out of
the fixer into `src/main/code/` and both features call them. The `github.open_pr` executor
dispatches on what the action names (a fix or issue work). No new task kind: opening a pull
request is the same write whoever prepared it.

**Clean-up and restart.** Work that was planning or implementing when Brian quit is marked failed
and can be retried. A committed worktree is kept until its proposal is decided, and removed when
the proposal is approved, rejected or expires.

**Settings.** An account and model for issue work (a Claude Code or Codex subscription account, as
for fixes) in **Settings › Repos**.

## Stages

1. **Share the fixer's steps.** Move implement, test, commit and push-and-open into
   `src/main/code/`; the fixer calls them. No behaviour change.
2. **Read issues.** `GhClient.issue(repo, number)` and `assignedIssues(repos)`.
3. **Issue work in the main process.** Migration, repository, the service (plan, implement,
   propose), executor dispatch, restart recovery, clean-up, the two metrics. Unit tests on the
   pattern of `test/fixer.test.ts`.
4. **Window.** IPC area and handlers, the Issues tab, settings, Inbox rows, the Processes label. A
   new smoke area `--issues` on the fake `gh`.
5. **Hostile content and docs.**
6. **Optional, needs its own go-ahead: automatic pick-up.** The GitHub poll also lists issues
   assigned to the owner (with a baseline, so connecting never floods the Inbox). A new assigned
   issue becomes an Inbox row with **Plan it**. With a switch and a label, the plan starts by
   itself. An `issue.assigned` event for agents.

## Decisions

1. By hand first; automatic pick-up last and optional.
2. Plan first, implement on a click, with a switch to go straight through. The plan is cheap and
   catches a misread issue before half an hour of agent time.
3. A draft pull request.
4. No issue comments in the first version.
5. Its own Issues tab; the PRs tab is already dense.
6. **Test files the agent touches are allowed and flagged.** The pipeline's guard refuses a fix
   that changes a test no finding is about. An issue usually needs a new or changed test, so the
   guard would refuse most honest work. The commit is made, and the proposal and the report list
   every test file and every file that decides what the tests run, before anything else.

## What it will not do

- Jira. The work item records where the issue came from, so a Jira source can be added.
- Work across several repositories for one issue.
- Push to a fork. The branch goes to the repository's `origin`; where the owner cannot push, the
  proposal fails and says so.
- Run without a Claude Code or Codex subscription account.
- Guarantee tests: a repository with no test command gets an untested commit, and the proposal
  says "untested" in its title.
