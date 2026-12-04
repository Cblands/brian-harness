# Agents

An agent is a prompt that Brian runs for you, with a persona, an account, a model and a set of
tools. It runs on a schedule, when something happens to a pull request or an alert, or when you
click **Run now**. Use agents for recurring work such as a morning summary, or to react to events
such as a review request.

## Creating an agent

Open the **Agents** page and add an agent. The editor has:

- **Trigger**: *Manual only*, *Schedule (cron)* or *Event*.
- **Action**: what a run does (see below).
- **Prompt**: what the agent should do. The trigger's details are added below your prompt.
- **Persona**, **account** and **model**. Leave the account and model on Auto to use the same
  [account choice and failover](providers-and-accounts.md#how-an-account-is-chosen-for-a-turn)
  as chat.
- **Tools** and **skills**, picked from the same lists as in chat.
- **Auto-context** (on by default): adds relevant [brain](brain.md#automatic-context) notes to
  each run's prompt. Brian searches with the agent's prompt and the trigger's title, not the
  event's data.
- **Trusted**: skips your approval click for writes at Act with approval. It never raises a task
  kind's level.

### Triggers

- **Schedule.** A cron expression with 5 fields, or 6 with seconds first, and an optional IANA
  time zone. Without a time zone the schedule uses local time.
- **Event.** One of the events below, with optional filters. Every filter you set must match.
- **Manual only.** Runs when you click **Run now**. Any agent can also be run by hand.

| Event | When it fires |
| --- | --- |
| `pr.review_requested` | Your review was requested on a pull request |
| `pr.new_team_pr` | A followed person opened a pull request, or marked a draft ready |
| `pr.approved` | Your pull request, or a starred person's, was approved |
| `pr.changes_requested` | Changes were requested on your pull request |
| `pr.new_comment` | New comments on your pull request, bots included |
| `pr.ci_failed` | CI failed on your pull request |
| `pr.merge_conflict` | Your pull request has a merge conflict |
| `pr.merged`, `pr.closed` | Your pull request was merged or closed |
| `pr.opened_by_me` | You opened a pull request that is not a draft |
| `pr.ready_for_review` | Your draft pull request was marked ready for review |
| `alert.opened`, `alert.updated`, `alert.acked`, `alert.closed` | An alert of yours opened, changed, was acknowledged or was closed |
| `alert.escalated` | An alert of yours was raised to a higher priority |

Filters for pull request events are repository patterns (for example `acme/*`), authors and
labels. Alert events can be limited to a priority or higher, for example P3 for P1 to P3. Alert
events fire only while you are on call; see [On-call](on-call.md).

### Actions

- **Run the prompt**: one model turn in the agent's own conversation, named "Agent: &lt;name&gt;".
- **Start a PR review** of the event's pull request. This starts the same review job as the
  **Review** action on the PRs tab, with no model turn of its own.
- **Investigate the event's alert** with the on-call investigator, runbooks and log tools.

## How a run behaves

- Each run is a job on the [Processes](pull-requests.md#processes) tab. You can stop it and retry
  it there.
- A run uses chat's account choice, budgets and failover.
- The agent is asked to end its reply with a small `brian-agent` block of JSON holding
  `needs_attention` and a one-line `summary`. A run that sets `needs_attention`, or that fails,
  becomes an inbox item that links to the run's message.
- Runs of one agent never overlap. A scheduled run is skipped while another run of the same agent
  is active. Event runs queue behind it.
- One event never runs the same agent twice.

## What an agent may write

Any write an agent attempts becomes a [proposal](autonomy.md#proposals), and the autonomy dial
decides what happens to it. An agent can never go past a task kind's level. Marking it trusted
only removes the approval click at Act with approval. A write that ran for an agent without your
click is reported as an attention item in the Inbox.

Read-only tools run whenever the agent calls them.

## Agents that ship with Brian

| Agent | Trigger | Starts | What it does |
| --- | --- | --- | --- |
| Review PRs requested of me | `pr.review_requested` | Disabled | Starts a review of the pull request |
| Morning PR digest | 08:30 on weekdays | Disabled | An example prompt that lists the pull requests needing you, using `prs_list` and `pr_get` |
| Investigate my alerts | `alert.opened`, P3 or higher | Enabled | Investigates the alert. See [On-call](on-call.md#investigations). |
| Nightly consolidation | 03:30 every day | Enabled | Tidies the brain's notes on what was learned. See [Brain](brain.md#nightly-consolidation). |
| Morning brief | 08:30 on weekdays | Enabled | Writes a brief of what needs you. See [Brain](brain.md#morning-brief-and-end-of-day-report). |
| End-of-day report | 17:30 on weekdays | Enabled | Writes a report of the day. |

Each is created once. If you delete or disable one, it stays that way. The enabled agents do
nothing until the feature they serve is set up: without an alert source there are no alert
events, and the brain agents need an account that can serve their model.

The two brief agents each spend one model turn per weekday on the agent's model, which is Auto by
default. Pick a cheaper model in the agent's editor, or disable them, if you do not want that.
