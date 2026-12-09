# Roadmap: what is not built

Brian was planned as a series of numbered phases (see the
[original plan](design/01-original-plan.md#phases)). Two of them are not built: phase 4, which
connects Slack, Gmail and Google Calendar, and phase 6, which turns Jira tickets into pull
requests. This page describes both as planned work, with the checks the plan set for calling each
one done. Nothing here is scheduled.

Three terms recur below. The *autonomy dial* is the per-task-kind setting that decides whether
Brian may only observe, may draft, must ask, or may act: its levels are Observe, Propose, Act with
approval and Act and report, and every kind of write starts at Observe. A *proposal* is a drafted
write waiting in the inbox for the dial and the user to decide. *The brain* is Brian's local
knowledge store (profile, notes and search). [decisions.md](decisions.md) has the full list of
terms and the reasons behind what is already built.

## Slack, Gmail and Calendar (phase 4)

Messages and email that need the user will arrive in the inbox the way pull requests and alerts do
today, with a draft reply available and every send or label going through a proposal. The plan's
build order puts this phase last.

### Slack

- Brian connects as a personal Slack app with a user token and watches direct messages, mentions
  and the channels the user chooses. Read scopes only; the scope to post is requested only when
  the user allows posting.
- A thread needs attention when it is a direct message or a mention and the last reply is not the
  user's.
- Drafts are made on demand, from a button. Brian drafts automatically only for rules the user
  sets.
- Posting a reply in the thread is a write. Its task kind, `slack.post`, already exists as a
  placeholder at Observe.
- Polling plan: the conversation list every 10 minutes, history and replies in rotation every 60
  to 90 seconds, a search for mentions every 2 minutes, all within a budget of 40 requests a
  minute.

### Gmail

- Brian signs in to a Google Workspace account with OAuth as a desktop client, using a loopback
  redirect. The helper for that flow already exists, because the MCP client uses it.
- The read-only scope is the default; the scope to modify mail is requested only for writes.
- Deterministic rules run first (sender, domain, mailing-list headers). A model categorises only
  what no rule matched, with structured output.
- Labelling and sending are writes. Their task kinds, `gmail.label` and `gmail.send`, already
  exist as placeholders at Observe.
- Sync plan: list the last seven days once, then read incremental history every 60 seconds, with a
  full resync when Gmail reports the history position has expired.

### Calendar

- Read-only tools over Google Calendar, and preparation notes for meetings.

### What this adds to features that exist

- **Events for agents.** Slack mentions and matching emails become events that can trigger an
  agent, next to the pull-request and alert events agents can already subscribe to.
- **Briefs.** The morning brief and the end-of-day report, which cover pull requests and alerts
  today, will include Slack and email.
- **Voice.** A one-time backfill of the user's sent Slack and Gmail messages will seed the brain
  with examples of how the user writes, and the difference between a draft and what was actually
  sent will be captured for Slack and email as it already is for reviews and replies on GitHub.
- **On-call findings in Slack.** An investigation will end with a proposal to post its findings to
  Slack. Today findings go to the On-call page and the brain only.
- **Metrics.** Threads flagged, drafts created, drafts sent edited or unedited (giving a draft
  acceptance rate), emails categorised and emails labelled. The event kinds are already declared.

### Checks for calling it done

- A seeded direct message appears in the inbox with a "draft" button, and approving the draft
  posts the reply.
- An email rule categorises a matching email deterministically; an email no rule matches is
  categorised by the model.
- The brief lists the previous day's actions.
- Voice examples are retrieved when a Slack reply is drafted.
- An alert's investigation produces a proposal to post its findings to Slack.

## Code work from Jira tickets (phase 6)

Brian will take a ticket, make the change in the right repository and offer a pull request, then
keep the pull request moving. Much of the machinery was built early for other features: the
repository list, the agent that works in a git worktree and commits only after the tests pass,
local reviews of other people's pull requests, pipelines that fix review findings and CI failures
on the user's own pull requests, and draft fix pull requests from on-call investigations.

What remains:

- **Automatic pick-up.** Work from a GitHub issue is built and starts by hand: see
  [Issues](guide/issues.md). Planned: the GitHub poll also lists the issues assigned to you, a
  new one becomes an Inbox row, and with a switch and a label you name the plan starts by itself.
- **Jira through an Atlassian MCP server.** Brian picks up a ticket, and comments and status
  transitions are proposals. Their task kinds, `jira.comment` and `jira.transition`, already exist
  as placeholders at Observe.
- **The loop after the pull request opens.** Brian reads review comments, pushes fixes as
  proposals and watches CI. Pipelines already do this for pull requests the user starts them on;
  the planned work is to run the same loop for pull requests Brian opened from a ticket.
- **Questions for the reporter.** A comment on the issue as a proposal, under a new task kind
  that starts at Observe.

### Checks for calling it done

- A small Jira ticket results in a branch and a pull-request proposal with passing CI. A GitHub
  issue already does, short of CI.
- A review comment on that pull request results in a proposal for a follow-up commit.
- A teammate's pull request results in a draft review in the inbox. Local reviews, and the agent
  that reviews pull requests requested of the user, already meet this one.

## Smaller planned items

- **Promote a finding to a runbook.** A runbook is the Markdown instructions an investigation
  follows for one type of alert. When the same finding recurs, Brian will propose adding the known
  cause, the query that found it and the first action that worked to the runbook. This is a new
  task kind that starts at Observe. Runbooks must stay concise: short bullets, edits that merge
  into existing entries instead of appending, no narrative. The related summaries per alert type
  are built; the proposal is not. Check: for a recurring alert the summary updates, and accepting
  the proposal yields a shorter runbook, not a longer log.

## Unconfirmed

These were deferred in the design documents, and it is not certain from the sources whether they
were built later.

- **Several review agents per review.** Running a review more than once and merging the runs into
  one draft, because single runs vary. No sign of it was found in the code.
- **Native Gemini support.** The first plan deferred Gemini and Ollama. Any OpenAI-compatible
  endpoint, Ollama included, can now be added as a custom provider; a dedicated Gemini backend
  does not appear to exist.
