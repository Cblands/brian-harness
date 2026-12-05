# Providers and accounts

Brian can talk to several model providers through several accounts at once. This page explains
how providers, models and accounts fit together, how Brian picks an account for a turn and moves
to the next one when it fails (*failover*), and how usage, limits and budgets are tracked.

Three terms, in the order you set them up:

- A **provider** is an endpoint that speaks the Anthropic or the OpenAI API.
- A **model** belongs to a provider and has a price.
- An **account** is one set of credentials for a provider. There are two kinds. An *API-key
  account* is called through the provider's SDK. A *subscription account* (a Claude or ChatGPT
  plan) is used by running the vendor's command-line tool, `claude` or `codex`, as a subprocess.

## Providers

**Settings › Providers** lists providers. Two are built in: `anthropic` and `openai`.

- To add another, give it a *family* (the `openai` or the `anthropic` protocol) and a base URL.
  The address must be `https`, or `http` on this Mac (`localhost`, `127.0.0.1`): an API key sent
  over plain `http` to another machine could be read on the way.
  Presets exist for OpenRouter, Groq, Ollama (local) and Together. Any OpenAI-compatible service
  or Anthropic-compatible proxy works the same way.
- Built-in providers can be disabled but not deleted. Other providers can be deleted once they
  have no accounts and no models.
- Custom OpenAI-family providers are called through the Chat Completions API. The built-in OpenAI
  provider uses the Responses API.

## Models

**Settings › Models** lists models. A model is identified by its provider and its id, so the same
id can exist under two providers.

- **Prices** are in US dollars per million tokens and drive cost figures and budgets. A blank
  price means unknown: turns on that model are recorded as *unpriced*.
- **Enabled.** Unticked models are hidden from pickers. Deleting a model keeps past messages and
  usage, and a deleted built-in model stays deleted.

### Price upkeep

No provider publishes a pricing API, so a price table ships with Brian. The **Price source**
column shows where each price comes from:

- *bundle &lt;date&gt;*: the shipped table. These prices follow the table when Brian is updated.
- *you*: you edited the price. Brian never overwrites it. When the shipped table has a different
  price, the row says *bundle differs* and offers **use bundle price**.
- *unpriced*: no price is known.

### New and withdrawn models

Brian refreshes each provider's model list through one of that provider's API-key accounts. The
default is weekly; **Check for new models** offers never, daily, weekly, every 14 days or every 30
days, and **Check now** runs it at once. An account card's **Refresh models** does the same for
one provider.

- New models arrive **disabled**, with the shipped price when one is known. One inbox item lists
  them and opens **Settings › Models** with them highlighted.
- Models the provider no longer lists are marked. They are kept with their history and leave the
  pickers after 30 days.

## Accounts

**Settings › Accounts** lists accounts by provider and has the **Add account** form.

| | API-key account | Subscription account |
| --- | --- | --- |
| Works with | Any provider | The built-in Anthropic and OpenAI providers only |
| Credential | An API key, encrypted with the macOS Keychain. Optional on custom providers, for example a local Ollama server. | The login held by `claude` or `codex` in a configuration folder |
| Tools | Called in-process through the provider's tool-calling API | Reached through [Brian's MCP server](tools-and-mcp.md) |
| Can run agent reviews, conflict resolution and fixes | No | Yes (see [Pull requests](pull-requests.md)) |
| Usage figures | Token counts and cost from each response | Token counts from the tool. Cost is shown as an API-equivalent figure. |

When you add a subscription account you choose where its login lives:

- **New isolated login**: Brian creates a configuration folder for the account, so several logins
  for one provider can coexist. Click **Log in (Terminal)** on the new account. Terminal opens
  with that account's environment and you sign in there. Removing the account signs that login
  out and deletes the folder; the other two kinds of login are yours and are left alone.
- **Use the CLI's existing login**: the account uses `~/.claude` or `~/.codex`.
- **Custom dir**: a configuration folder you name.

Each account card also has **Check** (re-checks the login or key), an **Enabled** switch, a budget,
and arrows that move the account earlier or later in the failover order.

## How an account is chosen for a turn

Every turn has a provider and a model. Brian builds an ordered list of that provider's accounts
and tries them in turn. Failover never changes provider, so the chosen model stays valid.

1. The account you picked for the turn, if it is eligible.
2. Subscription accounts, the one with the most headroom on its plan limits first, then in list
   order.
3. API-key accounts, in list order.

An account is skipped, with the reason recorded on the turn, when it is:

- disabled, or its provider is disabled;
- cooling down after a rate limit;
- over its budget;
- an API-key account on a built-in provider with no key stored;
- a subscription at or above the skip threshold on any limit that applies to the turn's model.
  The default threshold is 95%; **Settings › General › Usage sync and failover** offers 80%, 90%,
  95%, 98% and 100%. Limits for one model, such as a weekly limit for a single model, apply only
  to turns on that model. An account you picked is still tried first while it is under the
  threshold.

When an account hits a rate limit during a turn, it cools down until the reset time the provider
reported, or for 15 minutes when none was given, and the turn moves to the next account. An
account that fails with a login or key error raises an inbox item. If no account can serve a
turn, the turn fails and an inbox item says why. Each message records which account served it.

If the next account is of a kind that cannot run a tool or skill you selected, that tool or skill
is dropped and the turn shows a notice.

## Usage sync

Brian keeps each account's real usage in step with its provider. A sync runs shortly after
launch, on an interval (once a day by default; **Settings › General › Usage sync and failover**
offers never, 1, 6 or 12 hours, or a day), after each subscription turn, and when you click
**Sync usage** on the Usage page or in **Settings › Accounts**. A restart does not sync an account
again sooner than the interval.

- **Claude subscriptions.** Every Claude Code reply, from any chat turn, agent, review,
  investigation or fix, reports each limit window with its utilization and reset time. Brian
  records these as they arrive, so a sync uses the last turn's numbers when they are recent. For
  an account with no recent turn, Brian sends one very small Haiku turn (no tools, a one-line
  system prompt) to read the windows. This happens at most once per sync interval per idle
  account, or when you click **Sync usage**. You can turn the check off with
  **Check idle Claude accounts**; idle accounts then show "no data" until they are used.
- **Codex subscriptions.** Brian reads the newest rate-limit entry in the account's own session
  log, which Codex writes after every turn. This costs nothing but is only as fresh as the
  account's last turn, shown as "As of last turn".
- **API keys.** You can add an organisation admin key (Anthropic `sk-ant-admin…`, OpenAI
  `sk-admin…`) to an API-key account on a built-in provider. Brian then shows the spend the
  provider reports for the organisation in the current budget period. This figure is for display
  only: it covers every key in the organisation, so it never counts toward an account's budget.

The **Usage** page shows turns, tokens, cache use, cost, budget and limit bars per account, the
same per model, and recent turns with their source.

## Budgets

Each account can have a budget in dollars per day, week or month. Spend is what Brian itself
recorded for the account in the current period. For subscription accounts it is the
API-equivalent cost of the tokens used.

- At 80% of the budget, and again when it is exceeded, Brian raises one inbox item per period.
- An account over budget is skipped by failover until the period resets.

## Related settings

- **Cheap model tier** (**Settings › General**): a small, low-cost model, and optionally a fixed
  account for it, used for summaries and housekeeping such as [brain](brain.md) digests. The
  default is Claude Haiku 4.5 on the Anthropic provider.
- **Embeddings account**: see [Brain](brain.md#embeddings).
