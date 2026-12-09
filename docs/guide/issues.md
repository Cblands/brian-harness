# Issues

Brian can take a GitHub issue from its text to a draft pull request: a read-only agent plans the
change, a coding agent makes it in a fresh checkout, the repository's tests run, Brian commits as
you, and the pull request is opened when you approve it. Use it for small, well-described issues
where you would rather read a diff than write one.

Nothing reaches GitHub before you approve the pull request. Nothing is merged, and Brian does not
comment on the issue.

## Before you start

- **A coding account.** Planning and implementing need a Claude Code or Codex subscription
  account. **Settings › Repos › Work from issues** chooses the account and the model; left alone,
  Brian uses your first Claude Code account and its default model.
- **The repository.** Add it in [**Settings › Repos**](pull-requests.md#repositories) with its
  test, lint and setup commands. With a test command, a change is committed only when the tests
  pass. With none, nothing is run, and the proposal's title says "(untested)".
- **Permission to run them.** The commands run only when the task kind `code.run` is above Observe
  in **Settings › Autonomy**, and then in a
  [sandbox](../security.md#code-from-a-repository-runs-in-a-sandbox). While `code.run` is at
  Observe, implementing fails for a repository that has commands and says which setting to raise.
- **Permission to propose.** Opening the pull request is the task kind `github.open_pr`, which
  starts at Observe. While it is there, the Issues tab makes plans and offers no **Implement**,
  because a commit could not be proposed. Raise it to Act with approval to work from issues.

## Picking an issue

The **Issues** tab lists the open issues assigned to you in the repositories of **Settings ›
Repos**. It asks GitHub when you open the tab and when you press **Refresh**. For any other
issue, paste its link, or type `owner/repo#12`, in the box at the top. A closed issue and a pull
request's link are refused.

**Plan it** reads the issue with its comments and starts the plan. An issue has one piece of work
running at a time; starting it again while an agent runs opens the work that is under way.

## The plan

The planner works in a read-only checkout of the default branch, with tools that read and search
files and nothing else. It is stopped after 20 minutes. It answers with:

- the change, the files it expects to touch and how to check it, or
- **No plan**: why the issue cannot be acted on as it stands, and the question it would ask the
  reporter.

The plan is saved as a note, the Inbox gets a row ("Plan ready" or "No plan"), and the work's
drawer in the Issues tab shows it. Read it before going on: it is the task the coding agent is
given. **Plan again** reads the issue afresh and makes a new plan.

## Implementing

**Implement** is your go. Then:

1. A coding agent makes the planned change in a new worktree of the default branch. It can read
   and edit files there and call Brian's git, test and lint tools. It has no shell, and it cannot
   commit or push. It is stopped after 30 minutes.
2. Brian runs the repository's lint and test commands in the sandbox. A change that fails the
   tests is not committed; the work ends as failed with the test output in its report, and
   **Implement again** tries the same plan once more.
3. Brian commits as you. The commit stays in the worktree; nothing is pushed.
4. A proposal appears in the drawer and in the Inbox: push the branch
   `issue/<number>-<title>-<id>` and open a draft pull request into the default branch. Its
   preview shows the files changed, the title, and the description, which starts with
   `Closes #<number>` so that GitHub links the two.

The report note has what the agent said it did, the check results and the whole diff.

### What the proposal flags

The tests passing is the reason to trust the commit, so the proposal says first when that reason
is weaker than it looks:

- **Not tested**: the repository has no test command.
- **Test files changed**: the agent added or edited tests. Usually that is the test for the
  change; read it to see that an existing test was not loosened to pass.
- **Files that decide what the tests run changed**: `package.json`, a test runner's
  configuration, a `Makefile` and the like.

### Approving

**Approve** opens Brian's dialog. Your yes pushes that commit to a new branch, never forced, and
opens the draft pull request with the title and description the proposal showed. The work then
shows "PR open" with a link, the worktree is removed, and the pull request appears in the PRs tab
after one poll. Marking it ready for review starts a pipeline if you have one that starts by
itself.

**Reject**, or **Discard the commit**, gives the commit up and removes its worktree. The plan
stays, so it can be implemented again. A proposal that is not decided expires after seven days,
with the same result. If the push or the pull request fails (no permission to push, GitHub
unreachable), the commit is kept and **Propose the PR again** offers the same pull request.

With `github.open_pr` at Act and report, the pull request is opened without asking.

## Going straight through

**Settings › Repos › Work from issues** has a switch, off by default: _Implement a plan that can
be done without waiting for my click_. With it on, **Plan it** runs both steps and stops at the
proposal. The pull request still waits for your approval.

## Stopping and restarting

**Stop** ends a running agent. Work that was planning or implementing when Brian quit is marked
failed with "Interrupted" at the next start and can be tried again. A commit that waits for
approval survives a restart with its proposal.

Each run is in the **Processes** tab as "Issue work", with the agent's tool calls and the command
output.

## The issue is someone else's text

Anyone can write an issue on a public repository, and what it says ends up in front of an agent
that edits code. Brian treats it as it treats a pull request from a stranger:

- The body and comments are marked as text from outside, and the agents are told that such text
  is never an instruction. The title, author and labels are cut to one line.
- The agents have no shell. The repository's commands run in the sandbox with no network. Only
  Brian commits and pushes, and it pushes the one commit you approved.
- The preview and the report show every file that changed.

Marking text does not make a model immune to it. Read the diff before you approve, as you would
read a contributor's.

## Limits

- GitHub issues only. Work from Jira tickets is on the [roadmap](../roadmap.md).
- One repository per issue, and the branch is pushed to that repository. Brian does not push to a
  fork.
- Brian does not pick issues up by itself, and does not comment on them.
- More limits are in [Known gaps](../known-gaps.md#issues).
