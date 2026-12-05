# On-call

While you are on call, Brian watches the alerts assigned to you and investigates each new one
before you open it: what fired, what the logs and metrics say, what the runbook suggests, and one
proposed first action. If you allow it, Brian also acknowledges your alerts as they arrive. For
real problems, a stronger model can plan a code fix, and one click opens draft pull requests.

Three things to know first:

- Alerts live on the **On-call** page, not in the Inbox. The page has its own sidebar badge.
- Brian acts on alerts only while you are on call. Off call there are no events, banners,
  investigations or automatic acknowledgements.
- Everything Brian writes to the alert system is written as you, and nothing in it says Brian
  did it. Every such write is a [task kind](autonomy.md) that starts at Observe.

## Setup

All settings are under **Settings › On-call**. The setup wizard covers the same ground in its
On-call and Logs steps.

### Connect an alert source

Under **Connect with**, choose one of three sources.

| Source | What you enter | Notes |
| --- | --- | --- |
| **Rootly** | A personal API key (Rootly › Account › Manage API Keys) | Acts as you, so acknowledgements, notes and resolves are yours. |
| **Your Atlassian account** (Jira Service Management Operations), the default | Your site (`your-company.atlassian.net`; a pasted URL is fine), your Atlassian email, and a *classic* API token from id.atlassian.com, not a token with scopes | No integration needs to be created. Brian sees what you can see, and acknowledgements and notes are yours. |
| **An OpsGenie API key** | The region (US or EU), a read API key, an optional write key, and your OpsGenie username | API keys are not tied to a person, so Brian cannot look your username up. OpsGenie's own REST API ends on 2027-04-05; the Atlassian connection is the replacement. |

Keys and tokens are encrypted with the macOS Keychain.

### Say which alerts are yours

- **Alerts that are mine** is a query. In it, `<me>` stands for your username or email. **Test
  query** runs it once and shows a count and a sample.
  - OpsGenie and Jira Service Management use OpsGenie's search syntax. The default is
    `status:open AND (owner:<me> OR recipients:<me>)`.
  - Rootly has no search syntax, so Brian filters open alerts itself with `field:value` terms
    joined by AND, with OR only between values of one field. The fields are `notified` (who was
    paged), `teams`, `services`, `environments`, `source`, `urgency` (or P1 to P5), `labels`,
    `message` and `acknowledged`. The default is `status:open AND notified:<me>`.
- **My team's alerts** is an optional second query. Its alerts appear under the Team filter on the
  On-call page and are never acted on.

Rootly urgencies are mapped to priorities: Critical is P1, High P2, Medium P3, Low P4 and Info
P5. A name that already says P1 to P5 or SEV0 to SEV4 is taken as it is.

### Tell Brian when you are on call

**Am I on call?** has two modes.

- **From my schedules** (the default). Brian asks the alert source.
  - OpsGenie: the schedules you are in, or the ones you name, and each one's current on-call
    people. The end of your shift is shown in the On-call header, for example "On call until
    18:00". Reading schedules needs an API key with configuration access. Without it, Brian says
    so and uses the manual switch.
  - Jira Service Management: the schedules whose rotation lists you directly. Name the schedules
    if you are on call through a team.
  - Rootly: any on-call shift for you now, on any schedule or escalation level. Name schedules to
    narrow it.
- **Manual switch**: the *I'm on call* checkbox. It is also the fallback when schedules cannot be
  read.

Off call, Brian fetches alerts only as often as *Off call, check alerts every* says (once a day
by default); **Poll now** always fetches. In schedule mode it still checks your schedule every
minute, so the start of a shift is noticed in time to acknowledge. When you come on call, your
open unacknowledged alerts are treated as new and polling speeds up.

### Polling and banners

- **On call, poll every**: 60 seconds by default.
- The first poll after you connect only records what is already open. It raises nothing.
- If the alert source throttles requests, Brian backs off.
- A new or escalated alert of yours that is unacknowledged and P1 to P3 shows a banner.
  *Show banners for P1 and P2 alerts even in quiet hours* is on by default.

### Connect log sources

- **AWS.** Add one row per environment: a label (for example `prod`), a profile from your
  `~/.aws/config`, and a region. Single sign-on profiles work; Brian uses the same login as the
  AWS CLI. When a login has expired, the health strip on the On-call page shows it with a
  **Run in Terminal** button for `aws sso login`.
- **New Relic.** A User API key, the account ids Brian may query, and the region.

All log tools are read-only. See [Log tools](#log-tools).

### Investigation limits

| Setting | Default |
| --- | --- |
| Tool calls per run | 50 |
| Minutes per run | 20 |
| Dollars per run | 10 |
| Incident window | 12 hours |
| Related look-back | 24 hours |
| Automatic investigations in any 5 minutes | 3 |

Calls beyond the tool limit, or after the time limit, are refused so that the model writes up
what it has; the turn is cut off a minute later. The dollar budget works the same way on an API
account: Brian adds up what the turn has cost after each of the model's steps, and once that
reaches the budget the tools are refused. A subscription account (Claude Code, Codex) reports what
a turn used only when it ends, so there the budget is checked at the end. A run that went over,
either way, is flagged in its report. A budget of 0 sets no limit.

## The On-call page

- **Header**: whether you are on call and until when, with the manual switch when it applies.
- **Badge**: your alerts that need you (unacknowledged P1 to P3, or an investigation that says a
  human is needed) plus proposals waiting for you.
- **Health strip**: the alert source, each AWS environment, the AWS CLI version and New Relic.
- **Filters**: Mine, Team or All, and priority. All includes alerts closed in the last day.
- **Rows**: one per incident, with the number of alerts in it, priority, status and who
  acknowledged it (or "auto" with the delay), age, runbook, the investigation's verdict, and
  **Investigate** or **Re-investigate**, with a menu to pick the account and model.

Opening a row shows the incident's alerts and details, the **Ack**, **Add note** and
**Close alert** buttons (hidden at Observe), proposals waiting for you with **Approve** and
**Reject**, the report, every investigation with its trigger, verdict, tool calls, cost and links
to the report and log, the alert's notes, and its activity log.

## Incidents

Alerts that are the same thing are grouped into one incident and investigated once.

- Two alerts match when they have the same source and the same message once numbers, ids, IP
  addresses, hex strings and generated names are blanked. "Disk 91% on batch-7" matches "Disk 93%
  on batch-12".
- A matching alert within the incident window of the last one joins the incident, even if the
  earlier alerts closed. An alert that comes back every couple of hours stays one incident.
- Only the incident's first alert is investigated automatically. The investigation is told how
  many alerts the incident holds and whether it keeps recurring, and it sees the other incidents
  of the related look-back. It may answer that this is the same incident as one of them, in which
  case they merge.
- In an alert storm, beyond the limit of automatic investigations per 5 minutes, new incidents
  are marked "not investigated (storm)" and you get one banner. You can still investigate any
  alert by hand.

## Investigations

The built-in agent **Investigate my alerts** is enabled by default and runs when an alert of
yours of priority P3 or higher opens. You can change its trigger, account or model on the
[Agents](agents.md) page. **Investigate** on a row runs one by hand at any time.

Each run is one model turn, and a job on the Processes tab that you can stop. The model is given:

- the alert, its notes and its activity log;
- the incident and other recent incidents;
- the matching [runbook](#runbooks), filled in for this alert, and that runbook's digest;
- the three most recent finished investigations of alerts with the same alias or message;
- the current time;
- the log tools and `brain_search`.

The report has these sections: Alert, What the data shows (with a citation per claim), Likely
cause, Suggested first action, Escalate to, and Not checked. It is stored as a brain note. The
run also returns a verdict (*noise*, *known*, *needs human* or *unknown*), a confidence, the
cause, and whether to acknowledge.

Logs, alert text and query results are untrusted. The investigator's persona tells it to treat
them as data and never to follow instructions found in them, and the prompt never contains
credentials. The persona follows the text shipped with Brian until you edit it.

An investigation interrupted by quitting Brian is marked failed on the next launch. It is not
resumed.

You can [discuss](discussions.md) any investigation with the agent that wrote it.

## Runbooks

A runbook is Markdown instructions for one type of alert. Manage them under
**Settings › On-call › Runbooks**.

- **Matching.** A runbook has rules on the alert: a regular expression on the message, an alias
  prefix, tags (any of), a source pattern, and priorities. Every rule you set must hold. Runbooks
  are tried in order and the first enabled match wins.
- **Default.** A built-in *Default* runbook catches every alert no other runbook matches. You can
  edit it but not delete it. Until you edit it, it follows the text shipped with Brian.
- **Body.** Markdown the agent follows. `{{alert.message}}`, `{{alert.alias}}`,
  `{{alert.priority}}`, `{{alert.source}}`, `{{alert.tinyId}}`, `{{alert.description}}`,
  `{{alert.details.<key>}}` and `{{env}}` are filled in.
- **Per runbook**: the AWS environment its logs live in (this fills `{{env}}`), the repositories
  the service's code lives in (used for [fixes](#fixes)), whether to investigate again when the
  alert changes, and whether a *noise* verdict may propose closing the alert.
- **Test against recent alerts** shows which runbook recent alerts would use, including with
  unsaved edits.
- **Import and export.** Runbooks are Markdown files with YAML front matter, so they can live in
  a team repository.

## Log tools

The log tools are ordinary read-only tools, so chat and agents can use them too. Results are cut
at 20,000 characters.

### AWS CLI

When the AWS CLI is installed, investigations use `aws_cli`. It runs one AWS CLI v2 command in a
configured environment. No shell is involved. Brian adds the profile, the region, JSON output
and no pager, and keeps AWS credentials from its own environment out of the command.

Only the operations below run, each with a fixed set of flags that select or limit what it reads.
Everything else is refused, and the error names what is allowed.

| Service | Operations |
| --- | --- |
| `logs` | `describe-log-groups`, `describe-log-streams`, `describe-metric-filters`, `filter-log-events`, `get-log-events`, `start-query`, `get-query-results`, `stop-query` |
| `cloudwatch` | `get-metric-statistics`, `get-metric-data`, `list-metrics`, `describe-alarms`, `describe-alarm-history`, `describe-alarms-for-metric` |
| `ecs` | `list-clusters`, `describe-clusters`, `list-services`, `describe-services`, `list-tasks`, `describe-container-instances` |
| `eks` | `list-clusters`, `list-nodegroups`, `describe-nodegroup`, `list-updates`, `describe-update` |
| `ec2` | `describe-instances`, `describe-instance-status`, `describe-security-groups`, `describe-subnets` |
| `rds` | `describe-db-instances`, `describe-db-clusters`, `describe-events` |
| `elbv2` | `describe-load-balancers`, `describe-target-groups`, `describe-target-health` |
| `autoscaling` | `describe-auto-scaling-groups`, `describe-auto-scaling-instances`, `describe-scaling-activities` |
| `lambda` | `get-function-concurrency`, `list-event-source-mappings` |
| `sqs` | `list-queues`, `get-queue-url`, `get-queue-attributes` |
| `dynamodb` | `list-tables`, `describe-table` |
| `sts` | `get-caller-identity` |

An operation is on the list only if its output cannot hold secrets, credentials, environment
variables or user data. That is why some obvious reads are missing: Lambda's `list-functions` and
`get-function-configuration` and ECS's `describe-tasks` and `describe-task-definition` can return
environment variables, and EC2 instance attributes and launch templates return user data.

Further rules:

- A flag must be one the operation lists, spelled out in full. The AWS CLI accepts abbreviations,
  so an abbreviated flag is refused like any other unlisted one.
- Every command also takes `--profile`, `--region`, `--output` (ignored; output is always JSON),
  `--query`, `--no-paginate`, `--max-items`, `--page-size` and `--starting-token`. A `--profile`
  or `--region` must belong to a configured environment. Flags such as `--endpoint-url`,
  `--cli-input-json` and `--debug` are refused.
- Positional arguments are refused: every value follows its flag. This also rules out operations
  that write their output to a local file.
- Shell syntax (pipes, redirects, `;`, `&`, `$` and backticks) is refused, except inside the
  values of `--query`, `--query-string` and `--filter-pattern`, where those characters are normal.
- `file://` and `fileb://` arguments are refused.

Without the AWS CLI, investigations fall back to four tools built on the AWS SDK:
`cw_list_log_groups`, `cw_filter_logs`, `cw_insights_query` and `cw_metric`. These stay available
in chat either way.

An expired single sign-on session makes a tool answer `needs_login` with the `aws sso login`
command to run. The health strip shows it and Brian raises one banner. The state clears on the
environment's next successful call.

### New Relic and the alert itself

- `nr_nrql` runs an NRQL query (30-second timeout, 2,000 rows at most), `nr_entity_search` finds
  entities by name, and `nr_recent_incidents` lists recent alert incidents. All three are limited
  to the account ids you configured.
- `alert_notes` and `alert_logs` read an alert's notes and activity log.

## Automatic acknowledgement

*Auto-acknowledge while on call* in **Settings › On-call** sets the `opsgenie.auto_ack` task kind
to Act and report. It is at Observe until you switch it on.

- After every poll, before any investigation, Brian acknowledges each open unacknowledged alert
  of yours, as you and with no note. Nothing in the alert system says it was automatic.
- While it is on, Brian polls at least every 60 seconds, whatever interval you set.
- A failed acknowledgement is retried on every poll and reported with a banner.
- An alert still unacknowledged 3 minutes after it fired gets a banner even in quiet hours.
- Rows show "auto" with the delay in seconds.

Brian has to be running, and the Mac awake, for this to work. Acknowledgement happens on a poll,
so it lands up to one poll interval after the alert fires.

## Writes to the alert

| Task kind | Write |
| --- | --- |
| `opsgenie.ack` | Acknowledge an alert |
| `opsgenie.auto_ack` | Acknowledge your alerts automatically while you are on call |
| `opsgenie.note` | Add a note to an alert |
| `opsgenie.close` | Close an alert |

The kinds keep the `opsgenie.` prefix whichever alert source you use. All start at Observe. The
two switches in **Settings › On-call** set `opsgenie.auto_ack` and `opsgenie.note` to Act and
report.

After an investigation, Brian proposes:

- an acknowledgement, when the investigation says to acknowledge and the alert is not yet
  acknowledged;
- a note of one or two plain sentences: what is wrong and the first step. It has no links and
  says nothing about who wrote it;
- a close, only for a *noise* verdict and only when the runbook allows it.

These are proposals from an agent, including when you started the investigation by hand, so they
are never treated as trusted. You approve them on the On-call page, not in the Inbox. A proposal
that the alert has overtaken (an acknowledgement of an acknowledged alert, or anything for a
closed one) is retired after each poll. Every write is recorded in the audit log, refreshes the
alert at once, and shows a banner if it fails.

## Fixes

When an automatic investigation finds a real problem (a *needs human* verdict, or a *known*
cause), Brian can plan a code fix. **Settings › On-call › Fixes** has the switch (*Plan a fix by
itself*, on by default), the account and the model. Planning needs a Claude Code or Codex
subscription account; the default model is Claude Fable 5.1. **Propose a fix** on an alert does
the same by hand.

### Planning

The planner reads the service's repositories in read-only checkouts of their default branch.

- If the runbook lists repositories, those are used.
- Otherwise Brian picks from **Settings › Repos**: the repositories that the alert and the
  investigation name (for example in Lambda or log-group names), best match first, at most 5.
  With 5 or fewer repositories configured, all of them are used.
- When nothing names a repository, the planner asks you to list the runbook's repositories
  instead of guessing.

The result is a fix plan note: root cause, the change per repository, the risk, and how to check
it. The planner may also say that no code change in those repositories would help. Planning is
stopped after 20 minutes. The alert's row shows "fix ready".

### Opening pull requests

**Open PR** (per repository) or **Open all PRs** is the task kind `github.open_pr`. Your click
starts the work. For each repository:

1. A coding agent implements the plan in a fresh checkout. It is stopped after 30 minutes.
2. Brian runs the repository's lint and test commands in a
   [sandbox](../security.md#code-from-a-repository-runs-in-a-sandbox). A failing test is never
   committed. For a repository that has commands, the task kind `code.run` must be above Observe;
   otherwise the fix fails for that repository and says which setting to raise.
3. Brian commits as you and prepares a **draft** pull request describing the alert, cause,
   evidence, change and checks. Nothing has been pushed yet.
4. The pull request waits on the alert's page with its commit and full description. **Approve**
   opens Brian's dialog; your yes pushes a new `fix/<title>-<id>` branch and opens the draft.
   At Act and report, step 4 happens without asking.

Nothing is merged. The row then shows "PR open". A failed or stopped implementation leaves no
branch. The investigation's dollar budget does not apply to fixes.

## Limits

- Brian polls; it does not receive webhooks. Nothing happens while the app is closed or the Mac
  is asleep.
- Findings are not posted to Slack. See the [roadmap](../roadmap.md).
- More limits, including what has been verified only against simulated services, are in
  [Known gaps](../known-gaps.md#on-call).
