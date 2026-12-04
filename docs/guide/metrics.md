# Metrics

The **Metrics** page shows how much you use Brian itself: turns, runs, reviews, proposals and so
on. Use it to see which features earn their keep and which inbox items you never open. For tokens
and cost, use the **Usage** page instead; see
[Providers and accounts](providers-and-accounts.md).

## How activity is recorded

Brian keeps a local log of activity events. An event is written by the app when an action
completes, for example when a chat turn finishes or a review is posted. Every figure on the page
is computed from that log when you open it.

The log is stored in the local database and is never sent anywhere. **Settings › General ›
Danger zone** can clear it together with the audit log; see
[Getting started](getting-started.md).

## Range

The selector at the top right sets the period: **7d**, **30d**, **90d** or **All**. It starts at
30d. The Inbox panel is the exception and always covers the last 30 days.

## Tiles

| Tile | What it counts |
| --- | --- |
| Days active | Days, in local time, on which anything was recorded |
| Chat turns | Finished chat turns |
| Drafts created | Message drafts. Stays at zero until Slack support is built. |
| PRs opened | Stays at zero: nothing records this event yet. Pull requests opened by on-call fixes are counted as `fix_pr_opened` in the Events table. |
| PRs reviewed | Reviews posted to GitHub |
| Alerts investigated | Finished on-call investigations |
| Median time to finding | From an alert opening to its investigation report |
| Verdict mix | Investigation verdicts: needs human, known, noise, unknown |
| Review precision | Of the findings a pipeline's validators judged, the share they confirmed |

Hover over a tile for its definition. A tile with no data shows a dash.

## Rates

A **Rates** table appears once there is data for at least one of these:

- days active per week;
- draft acceptance (drafts sent unedited);
- median time to first finding;
- proposals approved and rejected;
- review precision;
- pipelines that converged and that gave up, with the number of fix cycles.

## Turns by

A breakdown of chat turns and agent runs by **provider**, **account** or **model**.

## Brain

The **Brain** panel covers the [brain](brain.md) over the selected range:

| Row | Meaning |
| --- | --- |
| Notes by kind | How many notes of each kind exist |
| Auto-context retrievals | How often notes were added to a prompt, in total and per day |
| Average tokens added per retrieval | The size of what automatic context adds |
| Prompt cache hit | Cache reads as a share of all input tokens |
| Saved by caching | An estimate: about 0.9 × cache reads minus 0.25 × cache writes, in input tokens, and in dollars when the model has prices in **Settings › Models** |
| Saved by trimming | Tokens left out of turns by context trimming, and the number of turns trimmed |
| Consolidation | Nightly consolidation runs, notes merged, notes deleted and profile suggestions made |
| Digests refreshed | Digest refreshes |
| Episodic notes | Notes written, and calls that answered "nothing new" |
| Voice exemplars and profile lines | Voice examples kept, and suggested profile lines you applied |

## Inbox

The **Inbox (last 30 days)** panel has one row per kind of inbox item: how many were raised, how
many you opened, and how many were resolved without being opened.

A kind that was raised at least 10 times and opened less than 20% of the time is marked "rarely
opened". Consider moving it to Activity or Off in **Settings › GitHub**; see
[Inbox](inbox.md).

Once the [setup wizard](getting-started.md#the-setup-wizard) has recorded anything, the panel
also shows an **Onboarding** card: how many runs finished, the median time, and for each step how
often it was done, skipped, and passed or failed its test.

## Events

The **Events** table lists every kind of event with its area, its count, and a small chart of 12
equal time buckets across the range.

Areas are Chat, Setup, Agents, Pipelines, Brain, Slack & email, On-call and Code. Every kind is
listed from the first day, so features you have not used show rows of zeros. So do the kinds that
nothing records yet: the Slack and email kinds, `pr_opened` and `ticket_picked_up`.

Some definitions that are not obvious from the names:

| Event | Counted when |
| --- | --- |
| `account_failover` | A turn was not served by the account you picked, or had at least one failed attempt before it was served |
| `model_switch` | A turn's provider or model differs from the previous turn of the same conversation |
| `persona_used` | A persona that has instructions was attached to a conversation |
| `search_run` | A search settled. Refinements typed within 3 seconds of each other count once. |
| `budget_alert` | A budget notice was raised |
| `mcp_tool_call` | Any tool was called through the registry |

## From a chat

The `metrics_summary` tool gives a model the same counts for a range (7d by default): the tiles
and every event kind that is not zero. See [Tools and MCP servers](tools-and-mcp.md).
