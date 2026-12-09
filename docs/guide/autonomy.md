# Autonomy

Brian only reads until you say otherwise. Every action that changes something outside a
conversation (posting a review, merging, acknowledging an alert, saving a brain note) has a *task
kind*, and each task kind has its own setting, the *autonomy dial*, that decides how far Brian
may go. This page explains the dial, the proposals queue that every write passes through, and the
audit log.

## The four levels

| Level | What Brian may do |
| --- | --- |
| **Observe** | Read only. Brian never creates the action, and its buttons are hidden. |
| **Propose** | Brian drafts the action as a proposal in the Inbox. It cannot run from the app. |
| **Act with approval** | The action runs after you approve it. Brian asks in a dialog of its own, and your yes there is the approval. |
| **Act and report** | The action runs at once without asking, and an inbox item reports what was done. |

As an example, here is what each level means for merging your own pull request (`github.merge`):

- Observe: the Merge action is hidden.
- Propose: Merge adds a proposal to the Inbox. Nothing is merged, and **Approve** on the proposal
  offers to raise the level first.
- Act with approval: Merge, or **Approve** on its inbox row, opens Brian's dialog; your yes there
  merges it.
- Act and report: Merge merges at once, and an inbox item says it happened.

**Nothing ships above Observe.** Every task kind starts there on a new install. A level is raised
only by you: in Settings, or by agreeing to the levels a settings file you import would raise.

Before raising a kind, read
[what each level permits](../security.md#what-each-autonomy-level-permits) to a model that was
steered by text it read: at Act and report, the model's judgement is all that is left.

## Setting levels

**Settings › Autonomy** lists every task kind, grouped by integration, with a four-position
control for each. At the top, a card titled "What can Brian do on its own?" sums up the current
state in plain sentences: what runs without asking, what runs after approval, what is only
drafted, which agents are trusted, and which read-only tools exist.

| Task kind | What it covers |
| --- | --- |
| `github.pr_review_post` | Post a review on someone else's pull request |
| `github.comment_actions` | Reply to and resolve review threads on your own pull request |
| `github.thread_reply` | Reply in threads from reviews you posted on other people's pull requests |
| `github.thread_resolve` | Resolve threads from reviews you posted, once Brian verified the fix in the code. At Act and report Brian resolves them by itself. |
| `github.pr_approve` | Approve someone else's pull request with no comment, at the end of a review follow-up |
| `github.merge` | Merge your pull request |
| `github.close` | Close your pull request |
| `github.push` | Push a local commit (a conflict resolution or pipeline fix) to your pull request's branch |
| `github.open_pr` | Open a draft pull request with a fix for an alert, or with the work for an [issue](issues.md). This pushes a new branch. |
| `brain.write` | Let a model save a note to the brain. The note is local only. |
| `code.run` | Run a repository's setup, test and lint commands on this Mac, in a [sandbox](../security.md#code-from-a-repository-runs-in-a-sandbox). A switch: off at Observe, on at any other level. No proposal is made for a command. |
| `skills.use` | Use skills in chats and agents. On Claude Code this also turns on its skill and file tools, limited to the chat's attachments folder. |
| `opsgenie.ack` | Acknowledge an alert |
| `opsgenie.note` | Add a note to an alert |
| `opsgenie.auto_ack` | Acknowledge your alerts automatically while you are on call |
| `opsgenie.close` | Close an alert. Investigations propose this only for noise, and only when the runbook allows it. |
| `mcp.<server>.<tool>` | One kind per external MCP tool that is turned on and counts as a write, which every tool does until you untick **write**. Created when the tool is turned on. |

The `opsgenie.*` kinds apply to whichever alert source you connected (Rootly, Jira Service
Management or OpsGenie). Five more kinds are listed as placeholders for integrations that are not
built: `slack.post`, `gmail.label`, `gmail.send`, `jira.comment` and `jira.transition`. Changing
them has no effect. See the [roadmap](../roadmap.md).

A task kind that Brian does not know is treated as Observe, so nothing unlisted can write.

### The first-run choice

On a first run the setup wizard asks once: start with everything at Observe (recommended), or
import a teammate's settings file. An imported file lowers levels as it lists them, and raises
one only after you agree to the list of raises in a dialog of its own. The wizard then offers
four kinds that people usually raise first. Raising any level, there or in Settings, opens
Brian's dialog first; lowering one never asks.
See [Getting started](getting-started.md#the-setup-wizard).

### The panic button

**Set everything to Observe**, at the bottom of **Settings › Autonomy**, stops Brian from writing
anywhere at once, including kinds whose level came from an imported file. Waiting proposals stay
in the Inbox but cannot run until you raise their kind again.

### Other places that change a level

- **Settings › On-call** has two switches that set a task kind directly: *Auto-acknowledge while
  on call* sets `opsgenie.auto_ack`, and *Note the finding on the alert* sets `opsgenie.note`.
  On is Act and report; off is Observe.
- Approving a proposal whose kind is at Propose asks whether to raise the kind to Act with
  approval. If you agree, the kind stays raised.

## Proposals

Every write is proposed first, and the dial decides what happens to the proposal.

| Level | What happens when a write is requested |
| --- | --- |
| Observe | Refused. No proposal is created. A write button shows a hint that links to **Settings › Autonomy**. |
| Propose | A proposal is created and waits in the Inbox. The button's label starts with "Propose:". |
| Act with approval | If you clicked the button and said yes in Brian's dialog, it runs now. If a pipeline or an agent that is not trusted asked, the proposal waits for **Approve**, which opens the same dialog. |
| Act and report | It runs now, and an inbox item reports it. |

A proposal row shows what it will do as a Markdown preview, with **Approve**, **Reject** and
**Open**. Further rules:

- **Expiry.** An undecided proposal expires after seven days.
- **Replacement.** Requesting the same write again replaces an undecided proposal for the same
  thing.
- **Execution.** An approved proposal runs as a job on the [Processes](pull-requests.md#processes)
  tab. Writes are quick, so they never wait behind model jobs.
- **Never repeated.** A proposal that has run cannot run again.
- **Reports.** A write that ran without a click for that exact action gets a report item:
  an activity item when it followed from something you did, an attention item when an agent
  asked. A failed write that an agent asked for is an attention item.
- **Alerts.** Proposals to acknowledge, note or close an alert are approved on the On-call page,
  not in the Inbox, and their reports and failures show there too.

## Agents, pipelines and tools

- **Agents can never exceed a kind's level.** Marking an agent *trusted* only skips the approval
  click at Act with approval. At Observe an agent's write is refused, and at Propose it waits like
  any other.
- **Pipeline stages can lower a level, never raise it.** A stage's autonomy override stays on the
  proposals it creates, so approving one in the Inbox cannot exceed it either. See
  [Pipelines](pipelines.md#what-a-pipeline-may-write).
- **Tools.** A tool marked as a write creates a proposal when a model calls it, and the model is
  told that the action is waiting. Read-only tools do not pass through the dial. See
  [Tools and MCP servers](tools-and-mcp.md).
- **Brian's own notes** (reviews, digests, reports) are not gated by `brain.write`. That kind
  covers a model's request to save a note.

## The audit log

Every write to an outside system is recorded with who asked (you or an agent), the task kind, the
action, the proposal it came from, and whether it succeeded. Clears on the Danger zone card write
an audit row too.

So does every command of a repository that Brian runs on this Mac (`code.run`): the setup, test
and lint commands of a pipeline or an on-call fix, and the tests an agent asks for. The row holds
the command, the worktree it ran in, whether it had network, and how it ended (the exit code and
the time, or that it timed out or was stopped). A command that was refused because `code.run` is
at Observe did not run and has no row.

**Settings › Autonomy** lists the log under **Audit log**, at the bottom of the page: the newest
200 rows, and **Older rows** adds the 200 before them, as far back as the log goes.

The search box looks through the whole log, not only the rows on the page. It keeps the rows
that hold every word you type, in any order and any case, in the kind, the integration, the
stored action, the result's detail, who asked (`you` or `Brian`) and how it ended (`done` or
`failed`). So `failed code.run` lists the repository commands that failed, and `acme/web#7`
lists what was written to that pull request.

The log itself is a table (`audit_log`) in the database, `harness.db`. **Clear metrics and audit
log** in **Settings › General › Danger zone** empties it.
