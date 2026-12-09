# Design documents

These are the plan and the briefs written before each stage of Brian was built, in the order they
were written. They are kept as written, apart from removed private references (paths on a personal
machine, the name of an internal server, one private repository name), headings adjusted so that
each file has one title, and links between the files. Each brief was addressed to whoever would
implement it, so they are terse and say "the owner" for the project's author.

Names in them reflect the time of writing. The app had a working title before it was named Brian;
the data folder and the environment variables have been renamed since, and source paths have since
been reorganised by feature area. The briefs refer to each other by phase number,
which the list below gives for each file. Where the build departed from a brief, the reasons are in
[../decisions.md](../decisions.md). Phase 4 and the rest of phase 6 were not built and are
described in [../roadmap.md](../roadmap.md).

| File | Written | Phase | What it decided |
| --- | --- | --- | --- |
| [Original plan](01-original-plan.md) | 2026-09-28 | all | Scope, stack, data model, the provider abstraction, the phases and their build order, risks, and notes for the implementer. |
| [Settings page and portability](02-settings-and-portability.md) | 2026-09-28 | 1.5 | Providers become data, models are editable, one Settings page, and nothing user-specific ships in the app. |
| [App metrics tab](03-app-metrics-tab.md) | 2026-09-28 | 1.5 | One generic event log and a Metrics view of how the app itself is used, separate from token usage. |
| [PRs tab with local AI reviews](04-prs-tab-and-local-reviews.md) | 2026-09-28 | 1.6 | GitHub through the `gh` tool, reviews drafted locally and stored as the first brain notes, and inbox notifications for PR events. |
| [Changes decided in conversation](05-changes-decided-in-conversation.md) | 2026-09-28 | 1 to 1.6 | The name Brian, usage sync and limit-aware failover, agent reviews, postable reviews, conflict resolution, the Processes tab, and the first write safeguards. |
| [Skills](06-skills.md) | 2026-09-28 | 2 | Provider skills in chat and agents, and custom skills written once and synced to every account kind. |
| [Autonomy dial, proposals, agents, MCP, skills](07-autonomy-proposals-agents-mcp.md) | 2026-09-28 | 2 | The four-level autonomy dial per task kind, the proposals queue, agents on schedules and events, the tool registry, Brian's MCP server and the MCP client with OAuth. |
| [PR pipelines](08-pr-pipelines.md) | 2026-09-29 | 2.5 | Staged review, validation, fixing, CI watching and comment handling on the author's own pull requests, with merge left to a human. |
| [Inbox noise](09-inbox-noise.md) | 2026-09-29 | 2 | Attention and activity tiers, bot filtering, one row per PR, auto-resolve, mutes and quiet hours. |
| [On-call](10-on-call.md) | 2026-10-07 | 5 | OpsGenie alerts, log sources (CloudWatch, New Relic), runbooks, the investigation agent, and a first profile editor. |
| [Brain](11-brain.md) | 2026-10-14 | 3 | Prompt caching, context trimming, hybrid retrieval, digests, nightly consolidation, and the morning and end-of-day briefs. |
| [Onboarding and reset](12-onboarding-and-reset.md) | 2026-10-15 | 1.7 | A ten-step setup wizard, a guarded full reset, and lighter clears. |
| [Code work from a GitHub issue](13-issue-work.md) | 2026-12-07 | 6, first part | An issue is planned read-only, implemented on a click, tested and committed, and offered as a draft pull request under `github.open_pr`. |

Phases were built in this order: 1, 1.5, 1.6, 2, 2.5, 5, 3, 1.7, and the first part of 6.
