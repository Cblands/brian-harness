# Pipelines

A pipeline carries one of your own pull requests from review to "ready to merge": a review,
validator passes that confirm or dismiss each finding, a coding agent that fixes the confirmed
ones, a watch on CI and review comments, a final check, and a gate where you decide. Use one when
you want your pull request checked and tidied before people review it, without doing each step by
hand.

Pipelines run only on your own pull requests. Other people's pull requests get a single
[review](pull-requests.md#reviewing-someone-elses-pull-request) instead.

## Before you start

- **A coding account.** The fix stage needs a Claude Code or Codex subscription account. Review
  passes can run on any account.
- **Repository commands.** Set the repository's test, lint and setup commands in
  [**Settings › Repos**](pull-requests.md#repositories). Validators may run the tests, and a fix
  is committed only when the tests pass. If no test command is set, nothing is run before the
  commit and the fix report says so.
- **Permission to run them.** Brian runs those commands only when the task kind `code.run` is
  above Observe in **Settings › Autonomy**, and then in a
  [sandbox](../security.md#code-from-a-repository-runs-in-a-sandbox): no home folder, and no
  network except for the setup command. While `code.run` is at Observe, validators do not run
  tests and the fix stage pauses for a repository that has commands.
- **Autonomy.** A pipeline's writes are proposals. With `github.push` at Observe a fix is
  prepared but cannot be pushed, and the run pauses to tell you. See
  [What a pipeline may write](#what-a-pipeline-may-write).

## Starting a pipeline

On a pull request of yours, open **Actions** on the PRs tab.

- **Start pipeline** uses the repository's pipeline.
- **Start pipeline…** lets you pick one.

You can also turn on *auto-start* in a pipeline. It then starts when Brian first sees a new
non-draft pull request of yours, or when one of your drafts is marked ready. An auto-started run
waits for your **Continue** before its first stage.

A run uses the pipeline as it was when the run started. Editing a pipeline never changes the
stages of a run in progress. The one thing a run reads from the pipeline as it is now is the
budget, so that a run paused at its budget can go on once you raise it.

## Stages

Each stage run is a job on the [Processes](pull-requests.md#processes) tab and can be stopped
there.

### Review

Pass 1 is the reviewer: the *Code Review Engineer* persona, with the same prompt as a pull
request review. Later passes are *validators* (the built-in *Review Validator* persona). A
validator receives the previous pass's findings and the repository, and for each finding it
confirms, modifies or dismisses it, with a reason and the fix. It may also report new findings.

- The stage stops early when a pass adds nothing new.
- Without a validator pass, the reviewer's findings count as confirmed.
- A finding judged twice with different results counts as unvalidated and is not fixed.
- Only confirmed findings are fixed.

How a pass runs depends on the account:

| Account | How the pass runs |
| --- | --- |
| Claude Code subscription | As an agent in a checkout of the pull request's head, with file reading and search, Brian's git tools (diff, log, show, blame) and `run_tests`, which runs the repository's test command in the sandbox. No shell and no edit tools. |
| Codex subscription | As an agent in the same kind of checkout. Codex works by running commands in its own sandbox. When the tests may be run, its commands may write the checkout and read the toolchains on your `PATH`, so that it can run the tests; otherwise they only read the checkout. Either way they have no network and cannot read the rest of your home folder. |
| API key | As a model turn with Brian's `repo_read`, `repo_grep`, `repo_list` and `repo_diff` tools, plus `run_tests` when the tests may be run, all bound to that checkout. |

The tests may be run when the repository has a test command and `code.run` is above Observe.
A reviewer or validator pass is stopped after 30 minutes.

### Apply fixes

A coding agent (a Claude Code or Codex subscription account) fixes the confirmed findings in a
worktree of the pull request's branch.

1. Brian runs the repository's setup command, if one is set, in the sandbox with outbound
   network so that it can download dependencies. A failing setup command fails the stage.
2. The agent makes the changes and may run the repository's test and lint commands. It is told
   never to commit or push. On Claude Code it has no shell: it gets file tools, Brian's git
   tools, and `run_tests` and `run_lint`, which run the two commands in the sandbox. On Codex its
   commands write the worktree only and have no network.
3. Brian runs the lint command and the test command in the sandbox, with no network. The lint
   result is recorded in the report. A failing test command means nothing is committed.
4. A fix that edits test files no finding is about is never committed, so the test gate cannot be
   passed by rewriting the tests. The same holds for the files that decide what the test command
   runs: `package.json`, test-runner settings such as `vitest.config.ts`, `jest.config.js` or
   `pytest.ini`, and a `Makefile`.
5. Brian commits as you, writes a fix report (the agent's summary, fixed or skipped per finding,
   the test output and the diff), and proposes the push (`github.push`). The commit message says
   it was prepared by Brian's pipeline.

Skipped findings and test failures go back as context for the next round. The agent is stopped
after 30 minutes; lint and test commands after 15 minutes each, and the setup command after 20.

If the repository has commands and `code.run` is at Observe, the stage pauses before it starts
and says so. Raise `code.run` and press **Resume**. Brian does not commit a fix it was not
allowed to test.

### Watch CI

Waits for the pull request's checks on the pushed commit. A failure, together with the failed
GitHub Actions logs, becomes a finding and goes through the apply stage as another fix round. If
the checks do not finish within the stage's timeout (60 minutes by default), the run pauses, and
**Resume** waits again.

### Comments

Runs a [comment review](pull-requests.md#comment-reviews-on-your-own-pull-requests) of the
unresolved threads. Replies and resolves are proposed (`github.comment_actions`). Threads that
need a code change are queued as findings for the next fix round; their replies are not posted
after the fix, so reply yourself or run the comment review again. While the run is active it keeps
listening: new comments start another comment pass.

### Gate

Stops for you with a message. The default pipeline ends with a gate that asks "Ready to merge?".
If `github.merge` allows it and GitHub reports the pull request mergeable, the gate also proposes
the merge. **Done** ends the run without merging.

## The default pipeline

Review (2 passes), Apply fixes, Watch CI, Comments, Validate (one validator pass on the new
diff), Gate.

Anything the final validation still finds, including new problems and queued comment changes,
sends the run back to Apply fixes. After *max fix cycles* rounds (2 by default) without
converging, the run pauses with "Needs a human: N cycles without convergence".

## Staying in charge

- Every stage waits for **Continue** unless its *Wait for my approval* box is unticked. Starting
  a run by hand approves the first stage. A gate always waits.
- **Continue** is on the inbox row, on the pull request's row, and in the run's timeline.
- **Pause** lets the current stage finish. **Resume** re-enters the current stage. A run paused
  while it waited for Continue waits for Continue again after Resume.
- **Stop** cancels the current stage and discards unpushed fixes and undecided proposals.

In the Inbox, a run that is waiting for Continue, at its last gate, or paused is one row with the
matching buttons and the reason. A run waiting for a proposal shows only the proposal's row,
marked as proposed by a pipeline.

## What a pipeline may write

| Stage | Write | Task kind |
| --- | --- | --- |
| Apply fixes (including CI fixes) | Push the fix commit to the pull request's branch | `github.push` |
| Comments | Post replies and resolve threads | `github.comment_actions` |
| Gate | Merge the pull request | `github.merge` |

- Reviews of your own pull request are internal documents and are never posted to GitHub.
- A stage's autonomy override can only lower a kind's level, and it stays on the proposal:
  approving it in the Inbox cannot exceed it either.
- A merge proposed at a gate runs at Act with approval at most, unless you raise the gate's merge
  level in the pipeline editor, which shows a warning.
- Pipeline proposals count as coming from an agent. One that runs without your click, or fails,
  is an attention item.
- If a push is refused or fails, the commit stays prepared. **Resume** proposes it again, and
  **Stop** discards the fix.

## Model choice and budget

- **Diversity** (on by default): a stage with no account or model set runs on a different
  provider from the stage before when an enabled account allows it, otherwise on a different
  model. The stage run records how its model was chosen.
- **Budget**: a run pauses once its recorded model spend reaches the pipeline's limit. The limit
  is checked before each stage and before each pass of a review stage; a model run that has
  started is not interrupted, so a run can go over by the cost of one. While a run is at its
  budget, a new review comment starts no comments pass. By default there is no limit. To let a
  paused run go on, raise the budget in the pipeline (or clear it), then **Resume**; stages that
  finished are not run again.

## Results

Reviews, validations, fix reports and CI failures are brain notes, linked from the run's
**timeline**. Open the timeline by clicking the *pipeline* chip on the pull request's row. The
notes are also found by search, and you can [discuss](discussions.md) them.

## Restarts and failures

- Quitting Brian stops the current stage but leaves the run in progress. The next launch
  re-enters that stage. Review passes already done are kept, and a commit waiting for its push
  stays prepared.
- A reviewer or validator answer that Brian cannot parse pauses the run. **Resume** tries again.

## Editing pipelines

**Settings › Pipelines** lists the default pipeline and any others, shows which repositories use
which, and has an editor with one card per stage. Drag a card or use its arrows to reorder. Per
pipeline you set the maximum fix cycles, the budget, auto-start and diversity. Per stage you set
the persona, the account and model, *Wait for my approval*, an autonomy override, and for a
review stage the number of passes and a persona and model per pass. **Duplicate** copies a
pipeline, and **Use for a repo…** assigns one to a repository.
