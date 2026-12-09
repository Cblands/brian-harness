# User guide

These pages describe how to set up and use Brian, in the order a new user needs them. To build and
start the app, see [Build and run](../../README.md#build-and-run) in the README. Terms such as
*account*, *autonomy dial*, *proposal* and *the brain* are defined once in the
[Terms](../decisions.md#terms) section of the decision log.

| Page | What it covers |
| --- | --- |
| [Getting started](getting-started.md) | First launch, the setup wizard, the window, the command-line tools Brian looks for, where data is stored, sharing settings, and reset and clears. |
| [Providers and accounts](providers-and-accounts.md) | Providers, models and prices, API-key and subscription accounts, failover, usage sync and budgets. |
| [Chat](chat.md) | Conversations, choosing the account and model per turn, personas, tools, skills and brain context in a chat, and search. |
| [Inbox](inbox.md) | What reaches the inbox, the attention and activity tiers, one row per pull request, mutes, quiet hours and the menu-bar icon. |
| [Autonomy](autonomy.md) | The per-task-kind dial that gates every write, proposals, the first-run choice and the audit log. |
| [Pull requests](pull-requests.md) | The PRs tab, local reviews, posting a review, review follow-up, comment reviews, conflict resolution, merge and close, repositories, and the Processes tab. |
| [Pipelines](pipelines.md) | Staged review, validation, fixing, CI watching and comment handling on your own pull requests. |
| [Issues](issues.md) | From a GitHub issue to a draft pull request: the plan, the change, the tests, and the proposal you approve. |
| [Agents](agents.md) | Prompts that run on a schedule, on an event or by hand, and the agents Brian ships with. |
| [Discussions](discussions.md) | Chatting with the agent behind a review, investigation or fix plan, and updating its findings. |
| [Brain](brain.md) | The profile, notes, search, automatic context, digests, what Brian learns from its own work, the daily briefs and context cost. |
| [On-call](on-call.md) | Alert sources (Rootly, Jira Service Management, OpsGenie), log sources, runbooks, investigations, automatic acknowledgement, incidents and fixes. |
| [Tools and MCP servers](tools-and-mcp.md) | Built-in tools, Brian's own MCP server and connecting external MCP servers. |
| [Skills](skills.md) | Custom skills synced to every account kind, provider skills, and how a turn uses them. |
| [Metrics](metrics.md) | The Metrics page: what Brian did, as opposed to what it cost. |

Related pages outside the guide:

- [Security model](../security.md): what runs locally, where credentials are kept, what each kind
  of agent run may do, and what leaves your Mac.
- [Known gaps](../known-gaps.md): limits and unverified behaviour to be aware of.
- [Decision log](../decisions.md) and [roadmap](../roadmap.md): why things are the way they are,
  and what is not built.
