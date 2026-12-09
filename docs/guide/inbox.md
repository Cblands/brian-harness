# Inbox

The Inbox is Brian's home screen: one list of the things that need you, from every source. It is
meant to be an exception queue, not an activity feed, so most of this page is about how Brian
keeps noise out of it.

## What reaches the inbox

- **Pull request events**: review requests, comments, CI failures, merge conflicts, approvals and
  the results of reviews Brian drafted. See [Pull requests](pull-requests.md).
- **Proposals**: writes waiting for your decision. See [Autonomy](autonomy.md).
- **Agent runs** that flagged themselves as needing attention, or failed. See
  [Agents](agents.md).
- **Pipeline runs** that are waiting for you or paused. See [Pipelines](pipelines.md).
- **Work from an issue**: a plan that is ready, or work that failed. See [Issues](issues.md).
- **Brian's own notices**: a budget at 80% or exceeded, a chat turn no account could serve, an
  account that needs a login or key, new models found, an MCP server that needs a sign-in or
  changed a tool you had turned on, the daily briefs, and profile suggestions from the nightly
  brain consolidation.

Alerts are not inbox items. They live on the [On-call](on-call.md) page, which has its own badge.

## Tiers

Every item has a tier.

- **Attention** items count toward the sidebar badge and the menu-bar count, and show a banner.
- **Activity** items sit in a collapsed section at the bottom of the Inbox with its own count.
  They are for information only.
- **Off** means no item is created.

**Settings › GitHub › Inbox notifications** sets the tier for each kind of pull request event.
The defaults:

| Event | Default tier |
| --- | --- |
| Review requested from me directly | Attention |
| Review requested from one of my teams | Activity |
| Teammate opened a PR, or marked a draft ready | Activity |
| Changes requested on my PR | Attention |
| People commented on my PR | Attention |
| Bot comments on my PR awaiting comment review | Attention |
| Someone approved my PR | Activity |
| My PR is approved and ready to merge | Attention |
| A bot approved or reviewed my PR | Activity |
| CI failed on my PR | Attention |
| Merge conflict on my PR | Attention |
| My PR was merged | Activity |
| My PR was closed | Activity |
| Local review ready | Attention |
| Comment review ready | Attention |
| Conflict resolution ready to push | Attention |

Three rules sit on top of the table:

- **Bots never reach attention.** An event whose actor is a bot (GitHub's Bot account type) is
  activity at most. Bot comments on your pull request collect in one row per pull request ("N bot
  comments awaiting comment review", with a **Review comments** button). A bot's approvals keep
  one row per pull request and reviewer, updated in place and never raised again on each push.
- **Starred teammates.** With *Any event on a starred teammate's PR goes to Attention* on (the
  default), a new pull request, a review request, an approval or a comment on a starred person's
  pull request is lifted to attention.
- **Off wins.** A kind set to Off stays off, whatever the other two rules say.

Brian tells direct review requests from team-wide ones by reading the pull request's
review-request history. If that lookup fails, the request counts as direct.

## When pull request events are raised

Each poll compares pull requests with what Brian stored last time.

- **Your pull requests**: approved, changes requested, new comments (batched per poll, your own
  ignored), CI failed (once per head commit), merge conflict, merged and closed.
- **Other people's pull requests**: your review was requested, a followed person opened a pull
  request, or a draft was marked ready for review. Drafts themselves stay quiet.

The first poll after you connect GitHub only records a baseline, and "new team PR" is raised only
for pull requests opened since the last poll, so adding a team never floods the inbox.

## One row per pull request

Every open event about a pull request folds into that pull request's single row.

- The title is the pull request. The body sums up the open events, for example
  "merge conflict · CI failed · approved by bob".
- The row's tier is the highest tier among its events, and the badge counts rows, not events.
- A drawer under the row lists each event.
- **Ack**, **Open** and **GitHub** act on the whole row. Opening the pull request on GitHub from
  the row acknowledges its items.

Rows clear themselves when the state changes:

| Change | What is resolved |
| --- | --- |
| The pull request is merged, closed or no longer tracked | Every row for it |
| A new head commit | CI-failed and merge-conflict events |
| A review request goes away | The review-request event |
| All review threads are resolved | Comment events |
| A comment review finishes | The bot-comments row |
| 24 hours pass | Merged and closed notices on your own pull requests |

## Working through the list

- A **source filter** at the top narrows the list to All, PRs, Proposals, Agents or Other.
- **Mark all as read** acknowledges every row shown. Proposals stay, because they need
  **Approve** or **Reject**.
- A proposal row shows a "What it will do" preview and when it expires.
- A pipeline row has **Continue**, **Done**, **Resume** or **Stop**, depending on its state.

## Mutes

To quieten one source without changing a tier, open a pull request's **Actions** menu on the PRs
tab and choose **Mute this PR for a week**, **Mute &lt;repo&gt; for a week** or
**Mute @&lt;author&gt; for a week**. Events from a muted pull request, repository or author go to
Activity only: no badge and no banner. Muting also moves the open attention rows that already
exist.

**Settings › GitHub › Muted** lists current mutes. Each has an **Unmute** button and a
**Mute from now…** choice that gives it another length: a day, a week, a month, or until you
unmute it. The new length counts from the moment you choose it.

## Quiet hours

**Settings › General › Quiet hours** suppresses banners during a daily window. The default is
19:00 to 08:00 and all weekend, and it is on. Items still arrive, and the badge still counts
them. On-call alerts of priority P1 and P2 can be allowed through quiet hours; see
[On-call](on-call.md#setup).

## The menu-bar icon

Brian keeps a speech-bubble icon in the menu bar with the number of attention rows next to it.

- Click it for a popover that lists up to 20 attention rows with their quick actions, including
  **Approve** and **Reject** on proposals. Activity rows are summarised as a count that opens the
  Inbox. Escape closes the popover.
- Right-click it for **Open Brian** and **Quit**.

## Tuning the noise

The Metrics page has an **Inbox** panel showing, per kind over the last 30 days, how many items
were raised, how many you opened, and how many were resolved without being opened.
**Settings › GitHub** uses the same numbers: for a kind raised at least 10 times that you opened
less than 20% of the time, it suggests moving the kind to Activity or Off.
