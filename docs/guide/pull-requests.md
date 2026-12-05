# Pull requests

The PRs tab lists open pull requests by you and by the people you follow, read through your own
`gh` login. From it you can have Brian draft a review of someone else's pull request, post that
review and follow its threads, and on your own pull requests handle review comments, resolve
merge conflicts, merge and close.

Nothing is written to GitHub unless the action's level on the [autonomy dial](autonomy.md) allows
it. On a new install every level is Observe, so Brian only reads and drafts.

## Setup

1. Install the GitHub CLI and sign in: `gh auth login`, with the scopes `repo` and `read:org`.
   Brian stores no GitHub token; every call goes through `gh`.
2. Open **Settings › GitHub** and choose whose pull requests to follow:
   - **Teams.** The teams your login belongs to appear as checkboxes. With *Include PRs opened by
     everyone in my selected teams* on (the default), their members are followed automatically.
     Membership is fetched from GitHub, cached for 12 hours and refreshed when the selection
     changes.
   - **People.** Add GitHub logins by hand, and add teams you are not a member of as `org/team`.
   - **Only these owners.** Restrict every query to these organisations or users. Empty means
     anywhere.
   - **Bots.** Pull requests opened by bots (Dependabot, Renovate, GitHub Actions and others,
     detected by GitHub's Bot account type) are excluded unless *Include PRs opened by bots* is
     on. Excluded pull requests are not stored and raise no notifications.

Your own pull requests and pull requests that request your review are always included.

### Polling

Brian refreshes every 3 minutes by default; **Settings › GitHub › Polling and reviews** offers
never, or 1 to 60 minutes. **Refresh** on the PRs tab runs a poll now.

A poll works in two steps to stay fast on large accounts. Light searches find which pull requests
exist and which changed. Full details (review decision, CI, merge state, size, labels) are then
fetched only for pull requests that are new or changed, your own, those with pending checks or an
unknown merge state, and up to 60 others per poll that have not been refreshed for 30 minutes.
The consequence: another person's unchanged pull request can show CI and merge state up to about
30 minutes old. **Refresh**, and every write Brian makes, re-fetches everything active in the last
7 days.

## The PRs tab

Pull requests are grouped into **Mine**, **Starred** and **Team**.

- **Filters.** The list defaults to pull requests active in the last 7 days (opened, or any
  activity) with drafts hidden. You can widen it to 30 days, 90 days or any time, show drafts,
  filter by repository or person, and show only pull requests that request your review.
- **Stars.** Click the star next to an author, or next to a person in **Settings › GitHub**, to
  put their pull requests in the Starred section. Starring someone outside your teams also
  follows them.
- **Badges.** Review decision (pending, approved, changes requested), *requested* when your
  review is requested, draft, and CI. A separate **merge state** badge shows one of: mergeable,
  mergeable · checks failing, behind base, blocked, conflicts, or merge state pending. An
  approved pull request can still be unmergeable, which is why the two are separate.
- **Unresolved.** The number of open review threads. It shows "…" while a refresh is checking
  and "?" if it was never checked. Your own pull requests are checked on every poll, others when
  they change or hourly.
- **Actions.** Each row has a status line (progress and elapsed time while something runs,
  links to results, or "Review failed · why?" which opens that job's log) and an **Actions** menu
  with everything you can do with the pull request. Actions that do not apply stay listed but
  disabled, with the reason, for example "not mergeable: blocked by branch protection". While
  something runs, a **Stop** button sits next to the menu.

Column widths are fixed, so the table does not shift as states change.

## Reviewing someone else's pull request

**Actions › Review** drafts a review with the account and model you used last.
**Review with…** lets you pick them. The review uses the built-in *Code Review Engineer* persona,
which you can edit on the Personas page. It tells the reviewer to confirm each issue before
reporting it and to include only findings it is very confident about.

The result is a local document: a brain note you read in the app and can find through search. It
is announced in the Inbox. Nothing reaches GitHub until you post it. Once the pull request gets
new commits, the row offers **Re-review**.

### Agent reviews and diff-only reviews

**Settings › GitHub › Review mode** chooses between two ways of reviewing.

| | Agent review (default) | Diff-only review |
| --- | --- | --- |
| Runs on | A Claude subscription account | Any account |
| How | Claude Code works in a temporary checkout of the pull request's head commit | One model turn over the description, commits and diff |
| Can read | The whole repository and any related repositories | The diff only |
| Tools | File reading and search, and Brian's git tools for the changes and their history (diff, log, show, blame). No shell | `pr_diff` to fetch one file's diff when the diff is large |
| Cannot | Edit files, use the network, or read outside its checkouts | See code outside the diff |

If you pick an account that is not a Claude subscription, or set the mode to *Diff only*, the
review is diff-only. With the account on Auto, an agent review tries your Claude subscription
accounts in failover order and moves to the next after a usage limit. The review page shows which
kind ran ("agent · read the repo" or "diff only"), and the job's log on the Processes tab lists
every file the agent read. An agent review is stopped after 30 minutes.

Agent reviews take longer and use more of your plan than diff-only reviews. Because they can
confirm an issue against the whole repository, they report findings; diff-only reviews lean more
on questions for the author. Neither kind runs the project's tests or builds.

The checkout is a temporary git worktree under Brian's data folder, made from Brian's own partial
clone of the repository or from the objects of a clone you mapped in **Settings › Repos**. Your
own working tree is never touched.

### Coverage

In an agent review, the diff of every changed source and test file must be read. Brian works out
from the agent's tool calls which files it read. A file counts when the agent opened it or read
its diff; searching does not count. If the agent skipped any, Brian sends it back once with the
list and its first draft, and keeps the rewritten review. The review page shows "read N of M
files", with "sent back once" when that happened, and lists anything still unread.

### Related repositories

With *Agent reviews also read related repos* on (the default), up to 5 other repositories are
checked out read-only at their default branch, so the agent can check the change against code
that uses it.

- The repository's own list in **Settings › Repos › Related repos** comes first.
- Then other repositories in Brian's list that the pull request names. The title and description
  weigh more than the diff. A repository name shorter than 6 characters with no dash or
  underscore, such as `api`, never counts as named.

Problems found in another repository are cited as `owner/repo:path:line` in the finding's text,
because GitHub comments can only be attached to the pull request's own diff.

Naming a repository is the author choosing what the reviewer reads, and your review is posted
where the author reads it. So the second rule applies only to a pull request from your side:
your own, one whose branch is in the repository itself (not a fork), or one by someone you
follow (a teammate, a starred person, a member of a selected team). A pull request from a fork
by anyone else gets only the repository's own list, and the reviewer is told not to quote those
repositories in its findings.

### Diff size and effort

- Small diffs go into the prompt whole, because that is cheaper than tool calls. The limit is
  **Put the diff in the prompt when under**, 20,000 characters by default. Larger diffs are not
  sent at all: the model gets the list of changed files in review order (source, then tests, then
  generated and lock files) and reads each file's numbered diff itself.
- **Effort** (default *high*) is passed to Claude Code for reviews, comment reviews and conflict
  resolution.

### Reviews vary

Treat a review as a sample. On one large pull request, four agent runs each found a different
subset of the same handful of issues, and one reached a different verdict.

## Posting a review

Each review carries a **Proposed review** at the top of its page:

- an overall comment;
- one inline comment per finding;
- inline questions for the author that are tied to a specific line, tagged "question";
- a recommended event: comment, approve or request changes.

Edit or untick anything, pick the event, and click **Post review**. Brian submits it as one GitHub
review from your `gh` login.

- Choosing *Pending (finish on GitHub)* creates a pending review that you submit on GitHub.
- An **Approve** may be posted with no overall comment and no inline comments. *Comment* needs
  something to say, and *Request changes* needs an overall comment.
- Every comment is checked against the diff before posting. A line GitHub cannot attach a comment
  to becomes a file-level comment, and a comment on an unknown file becomes a paragraph of the
  overall comment, so one bad line number never rejects the whole review.
- A draft can be posted once.
- If the pull request has new commits since the review, the page warns that comments are placed
  on the reviewed commit and may show as outdated, and suggests a re-review.

Posting is the task kind `github.pr_review_post`. At Act with approval your click opens Brian's
dialog, and your yes there is the approval; the write is recorded in the audit log.

When you edit a draft before posting, Brian keeps the difference as an example of how you write.
See [Brain › Voice examples](brain.md#voice-examples).

## Review follow-up

After you post a review, Brian follows its threads so you do not have to keep checking the pull
request. **Settings › GitHub › Follow up on reviews I post** turns this on or off; it is on by
default.

Every comment Brian posts for you becomes a followed thread. The next poll matches it to its
GitHub thread, and after that each poll reads the pull request's threads and head commit in one
query.

### Checks

When the author replies or pushes, Brian checks the threads once the pushing has stopped.

- The wait is *Check once pushing stops for*, 10 minutes by default.
- At most one check runs at a time per pull request, with a daily limit per pull request of 8 by
  default.
- Only threads with new replies, or whose file changed since the last check, are looked at. The
  rest are passed without a model call.
- The check is one model turn on the review's account and model, with the reviewer persona and
  read-only repository tools over a checkout of the new head. Without a checkout it judges from
  the replies alone and says so.

The check returns one verdict per thread: *fixed*, *not fixed*, *partly*, *pushback*, *question*,
*later* or *thanks*, with a one-line note. For not fixed, partly, pushback and question it also
drafts one reply in your voice.

### What happens next

- **Verified fixes** are resolved on GitHub by Brian once `github.thread_resolve` is at Act and
  report. Below that, the thread offers **Resolve**.
- A thread the author resolved that is not actually fixed is flagged.
- *Later* and *thanks* need no reply.
- Nothing else is posted without you. Replies are `github.thread_reply`.

### The Threads page

Open it from the thread-count chip on the pull request's row, from the inbox row, or from
**Follow-up threads** on a posted review. One inbox row per pull request exists while something
needs you.

- **Needs you**: the verdict, Brian's note and the editable draft, with **Post reply**,
  **Resolve**, **Skip** and **Discuss**. **Post N replies** and **Resolve N** act on several at
  once.
- **Waiting on the author** and **Settled** (collapsed) list the rest.
- Keyboard: `j` and `k` move between threads, Enter posts the focused reply, `e` edits it and `s`
  skips.
- When every thread is settled, **Ready to approve** posts an approval with no comment
  (`github.pr_approve`). The approval is for the commit Brian last checked the threads at. If the
  author has pushed since, it is not posted: Brian checks the new commits first. Brian reads the
  head from GitHub again just before it posts, and does not approve when it cannot.
- When more than a set number of lines changed outside the threads (300 by default), the page
  suggests a re-review.

**Discuss** on a thread opens a [discussion](discussions.md) whose **Update findings** rewrites
the draft reply.

The next review of the same pull request is told which threads are still open, so it does not
repeat them. If its draft has a comment that repeats one, the draft panel marks it "will be posted
as a reply there instead", with an override, and posts it as a reply in the open thread.

## Comment reviews on your own pull requests

When your pull request has unresolved review threads, **Actions › Review comments** has the
built-in *PR Comment Resolver* persona draft a document. Its first section is **Recommended
actions**: for each thread, one of reply, reply and resolve, resolve, code change or no action,
with the exact reply text. Findings follow. The document is a brain note and an inbox item.

On its page, an actions panel lets you edit and tick the actions. **Perform** then posts the
replies and resolves the threads as you.

- This is the task kind `github.comment_actions`. At Observe the button is not offered; at
  Propose it adds a proposal; at Act with approval your click and your yes in Brian's dialog run
  it.
- A comment review never changes code. A "code change" action posts only its reply.
- Actions that are done are never repeated.

**Prompt for your coding agent** gives you a copyable prompt built from the review, including
your edits, for all open threads or for code changes only. It tells a coding agent working in
your own checkout to check each comment against the code, change code only where the comment
holds, run the relevant tests, not commit, and report per thread with a reply to post. To have
Brian make the changes itself, use a [pipeline](pipelines.md).

## Resolving merge conflicts

On your own pull request, click the *conflicts* badge to start with the default account, or use
**Actions › Resolve conflicts with…** to pick a Claude subscription account and model. Conflict
resolution needs a Claude subscription account.

1. Brian fetches the branches and merges the base branch into the pull request's branch in a
   separate git worktree under its data folder.
2. Claude Code runs there with file tools and Brian's read-only git tools (what changed, `log`,
   `show`, `blame`). It has no shell, so it cannot run a command or commit. It is stopped after
   20 minutes.
3. Brian checks that no conflict markers remain and commits the merge locally, using your git
   identity and skipping hooks.
4. Brian writes a report: the agent's summary per file, plus `git show --remerge-diff`, which
   shows exactly how the resolution differs from git's automatic merge.

Nothing is pushed until you open the report and click **Push**. The push is the task kind
`github.push`, approved in Brian's dialog. It is a plain `git push`, never forced, so it fails safely if
someone pushed in the meantime. **Discard** deletes the worktree.

The project's tests are not run, so check the result before pushing. Your own checkout is never
touched. Fetches and pushes use `gh auth git-credential`.

## Merge and close

On your own pull requests, the **Actions** menu offers **Merge** and **Close PR**.

- Merge is enabled only when GitHub reports the pull request mergeable, and uses the repository's
  default merge method. A merge is for the head commit shown in its dialog or proposal: if the
  branch gets another commit before it runs, GitHub refuses the merge and you start it again.
- Each needs its task kind (`github.merge`, `github.close`) above Observe, and your yes in
  Brian's dialog at Act with approval. At Propose the menu item reads "Propose: merge…" and adds a proposal. At Observe
  the items are hidden and the menu links to **Settings › Autonomy** instead.
- Once GitHub confirms, the pull request leaves the table at once and a refresh runs in the
  background. A pushed conflict resolution switches the badge to "merge state pending" in the
  same way.

## Repositories

**Settings › Repos** lists the repositories Brian checks code out from. Reviews, pipelines,
discussions and on-call fixes all use it.

For each repository you can set:

- **Local checkout**: an existing clone of yours. Brian reuses its git objects and never touches
  its working tree. Without one, Brian makes a partial clone in its data folder the first time it
  needs the code.
- **Test command**, **lint command** and **setup command**: run by pipelines and fixes in their
  temporary checkouts, in a [sandbox](../security.md#code-from-a-repository-runs-in-a-sandbox)
  with no home folder and, after setup, no network. They run only when the task kind `code.run`
  is above Observe; until then the page shows a notice.
- **Related repos**: repositories that an agent review of this one always reads.
- **Pipeline**: which [pipeline](pipelines.md) the repository uses.

Add a repository by `owner/repo`. Brian gets the default branch from `gh` and looks for an
existing clone in the usual places under your home folder; **Choose…** picks one by hand.

### The list fills itself

With *Add repos automatically* on (the default), Brian adds:

- repositories that have pull requests in the PRs list, after every poll;
- the repositories of the teams selected in **Settings › GitHub**, once a day, skipping archived
  ones and those nobody pushed to for a year;
- clones under your home folder, from one scan of the usual places. The scan also links listed
  repositories to the clone it finds. **Scan for clones** repeats it.

Added rows say where they came from. **Remove** remembers the repository so it is not added
again, and **Allow again** undoes that. Nothing is cloned until a review or fix needs it. A
filter box appears once the list has more than 8 repositories.

No command is filled in automatically, because pipelines and fixes run these commands on your
Mac. **Suggest commands** reads `package.json` (with the package manager from its lockfile), a
`Makefile`, `go.mod`, `Cargo.toml` or `pyproject.toml` from your clone or from GitHub, and saves
the suggestions only when you click **Use these**.

## Processes

The **Processes** tab shows every background job: reviews, comment reviews, writes to GitHub,
conflict resolutions, agent runs, pipeline stages, investigations, fixes, follow-up checks and
brain jobs. The sidebar badge counts jobs that are pending or running.

- Jobs are grouped under **Running**, **Pending**, **Failed** and **Completed**.
- Expand an entry for its log: the steps, the account and model used, every failover attempt
  with its reason, the error, a *How to fix* hint for errors Brian recognises (for example an
  outdated Claude Code), and for agent jobs the agent's messages and each tool call.
- **Stop** ends a running job, and **Cancel** removes a pending one. Stopping aborts the model
  turn or kills the agent. A stopped job never pushes or posts.
- **Retry** runs the job again with the same account and model.
- At most 3 model or agent jobs run at once; the rest wait under Pending. Writes to GitHub never
  wait.
- A job interrupted by quitting is marked failed on the next launch, and its worktree is removed.
- Finished entries beyond the newest 300 are removed at startup.
