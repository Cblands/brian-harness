# Brain

The brain is Brian's local knowledge store: a short profile of you, notes, and search over them.
("Brian" is the app; "the brain" is this store.) Brian uses it to give models the context they
need without replaying history: a profile on every call, a few relevant notes on demand, and
short summaries in place of long records. This page covers what is stored, how it reaches a
prompt, what Brian adds to it by itself, and what it costs.

Everything in the brain is stored on your Mac. The one way note text leaves it, other than inside
a prompt, is the optional [embeddings](#embeddings) feature.

## Profile

**Brain › Profile** is a short Markdown document about you: who you are, your teams, the services
you own, your environments, and how replies should sound. It starts as a template of headings
and hints.

- Every chat turn and agent run gets the profile in its system prompt, after the base prompt and
  before the persona, on every account.
- Hints (HTML comments) and empty sections are never sent, so the untouched template costs
  nothing.
- The editor shows a live token estimate, at about four characters a token, against a limit of
  2,000 tokens. Saving over the limit is refused.

## The Brain page

| Tab | What it holds |
| --- | --- |
| **Search** | Search over all notes |
| **Notes** | Notes by kind, with an editor |
| **Suggestions** | People and services Brian could add as notes, and profile lines proposed by the nightly consolidation |
| **Digests** | Short summaries per repository, alert type and agent |
| **Profile** | The profile editor |
| **Context used** | A log of which notes were added to which prompts |

### Notes

You can write notes of these kinds: note, person, service, decision, exemplar and episodic. Notes
that Brian writes keep the kind it gave them: reviews, comment reviews, conflict resolutions,
validations, fix reports, CI failures, investigations, fix plans, digests and briefs. All are
searchable.

A model can save a note with the `brain_put` tool. That is a write under the `brain.write` task
kind, which starts at Observe, where the attempt is refused. Because the note is local only, Act
and report is a reasonable level to raise it to. See [Autonomy](autonomy.md).

### Suggestions

Brian suggests *person* notes from your GitHub teammates, starred people and team members, and
*service* notes from **Settings › Repos**, runbooks and alert sources. One click adds a note.
Nothing is created by itself.

## Search

Search is hybrid: full-text search and, when embeddings are on, search by meaning, with the two
result lists fused by rank. Full-text search first looks for notes containing all the words, then
for notes containing any of the significant ones. With embeddings off, everything is full-text.
If an embedding call fails, search falls back to full text and **Settings › Brain** shows the
error.

Models search the brain with the `brain_search` tool, which can be limited to kinds and returns
each hit's id, kind, title, snippet, score and source. `brain_get` reads one note in full.

### Embeddings

Embeddings are optional. In **Settings › Brain**, pick an OpenAI or OpenAI-compatible API-key
account. Brian never sends notes to a provider just because a key for it exists for chat.

- Note titles and bodies are embedded with `text-embedding-3-small`. Notes over 1,500 tokens are
  split into overlapping chunks.
- The vectors are stored in the local database.
- Picking the account, or turning the switch on, starts a backfill job on the Processes tab.
  After that, every new or edited note is embedded a few seconds after it is written, and a
  deleted note loses its vectors. **Embed the rest** embeds any notes still missing.
- Only note text is embedded, never secrets, API payloads or tool results. Strings that look like
  secrets (API keys, tokens, private keys, `password: …`) are replaced with `[redacted]` first.
  The same replacement runs when a model writes a note and when a note is given to a model; see
  [Security](../security.md#secrets-in-text-brian-reads).
- The text of each search query, and of each message that automatic context searches for, is
  sent to the embedding account in the same way, redacted first.
- Embedding tokens are recorded as usage on that account.

The switch defaults to on once an account is picked. With the switch off, with no account, or
when the vector extension cannot load, everything is full-text and **Settings › Brain** says so.

## Automatic context

Automatic context adds the most relevant notes to a prompt without anyone asking.

- In chat, the composer's **Brain** switch controls it per conversation. New chats follow the
  default in **Settings › Brain**.
- For agents, the **Auto-context** box controls it, on by default.

By default at most 5 notes and 3,000 tokens are added; you can raise these to 8 notes and 4,000
tokens. A note is added only when it is close enough in meaning (similarity of at least 0.35 by
default) or, without embeddings, when it contains enough of the message's significant words.

The notes are added to the latest user message as reference material, not to the system prompt.
The stored message stays what you typed. Each turn shows a collapsible **Context used** strip
naming the notes, and **Brain › Context used** keeps the log.

## Digests

A digest is one short summary, at most about 300 tokens, for a scope that had activity in the last
30 days. **Brain › Digests** lists them.

| Scope | Summarises |
| --- | --- |
| A repository | Open pull requests, merges, review findings, validations, fix reports, CI failures and pipeline outcomes |
| An alert type (a runbook) | Investigations: verdicts, causes, first actions, and whether the alert closed |
| An agent | Runs and failures |

Every 10 minutes Brian refreshes the digests whose sources changed, each at most once an hour.
A refresh is a *Brain: digest* job: one turn on the cheap model (**Settings › General**), given
the previous digest and only what happened since. Nothing runs without an account that can serve
the cheap model.

Each digest is also a brain note, so search and automatic context find it. The brief agents read
digests directly, and an investigation gets its runbook's digest. **Refresh now** refreshes one
digest. Each kind can be turned off in **Settings › Brain**; a kind that is off is hidden and
left out of the briefs.

## What Brian learns from its own work

Three features add to the brain from Brian's own activity. Each has an off switch in
**Settings › Brain**, and each uses the cheap model.

### Episodic notes

After a pipeline run ends, an investigation finishes, a review follow-up check returns its
verdicts, or a prompt agent's run ends, one cheap-model call is given what happened and the notes
already kept for that scope. It writes one to three standalone lines of what was learned, as a
note of kind *episodic* scoped to the repository, the alert type or the agent. When the model
answers "nothing new", nothing is written.

This runs in the background, one call at a time, and does not appear on the Processes tab. A
failed call is dropped. Brian's built-in brain agents write no such notes about themselves.

### Voice examples

When you post a drafted pull request review, a drafted follow-up reply or a comment-review reply
after editing it, Brian keeps the edited pieces (the draft and what you posted) as one note of
kind *exemplar* scoped to the repository. Unchanged and unticked pieces are ignored. The pair is
stored at once, and the cheap model then adds a one-line "What changed".

Review drafts and follow-up checks are given up to three of these examples, the same repository's
first, under the heading "How I edit your drafts". They show under **Context used** on the
review's turn.

### Nightly consolidation

A built-in agent, *Nightly consolidation*, runs at 03:30 local time and goes through every scope
that has at least two episodic notes. One cheap-model call per scope returns:

- duplicates to merge (the newest note keeps the merged lines);
- notes that a newer note supersedes, which are deleted;
- facts that at least three notes support.

Merges and deletions are applied. They touch only Brian's own episodic notes. Facts become
**profile suggestions** in **Brain › Suggestions**. There, **Add to profile** (after any edit you
make) appends a line to that profile section, creating the section if needed and refusing if the
result would pass the 2,000-token limit. **Dismiss** drops the suggestion. Nothing edits the
profile by itself, and a fact already suggested, applied or present in the profile is not
suggested again.

The run stops once its budget is spent ($0.25 by default) and writes a report note. When it made
suggestions, its inbox row opens **Brain › Suggestions**. **Run consolidation now** on that tab
starts a run by hand.

## Morning brief and end-of-day report

Two built-in agents, enabled by default and editable on the Agents page: **Morning brief** at
08:30 on weekdays and **End-of-day report** at 17:30 on weekdays.

Brian gathers the data for each run itself, with no tool calls:

- what needs you in the Inbox, and proposals waiting for approval;
- pull requests needing you: review requests, and your own with changes requested, failing CI,
  conflicts, or approved and mergeable;
- pipelines in flight;
- alerts investigated in the last 24 hours;
- budgets and plan limits that are more than half used;
- every digest.

The end-of-day report adds what Brian did today (activity counts and the writes in the audit log)
and what it needs from you.

The agent's prompt is optional extra instructions. The reply becomes a dated note, for example
"Morning brief 2026-10-14", and one attention item in the Inbox that opens it. The tone comes
from your profile's voice section. Each run is its own archived conversation, so earlier briefs
are not replayed into today's. The agents run on the agent's account and model, Auto by default.

## Context cost

Two mechanisms keep long conversations affordable. Both are automatic.

### Prompt caching

On Anthropic-family API-key accounts, Brian marks up to four points in each request for the
provider's prompt cache, with a five-minute lifetime: the system block (which caches the tools
with it), an anchor in the older history that moves every 8 messages, the current message as
typed, and in a tool loop the newest tool result. The next turn sends the same prefix unchanged,
so every turn after the first reads the conversation so far from the cache.

- The system prompt (base prompt, profile, persona, a discussion's context) contains nothing that
  changes per turn. Notes retrieved for a turn are placed after the cached part.
- A very short prefix is below the provider's minimum cacheable size and is not cached.
- Any change of model or account starts a new cache.
- Cache reads and writes are recorded per turn. The **Usage** page shows a *Cache hit* column
  (cache reads divided by all input) per account and per model.

### Context trimming

Before a turn that replays the transcript (API-key accounts, and subscription accounts starting a
new session), Brian estimates its size at about 3.5 characters a token. On Anthropic API-key
accounts the estimate is corrected with the provider's token-count endpoint once the request
passes half the budget. The budget is the model's context window minus room for its answer.

When the transcript is over budget, the oldest middle messages are dropped in pairs until it is
at 80% of the budget, so the cut does not move on every turn.

- The first exchange and the last 6 messages always stay.
- The system prompt is never touched.
- The first kept message starts with `[earlier turns omitted: N messages]`, and the turn shows a
  notice.
- A model with no context window set in **Settings › Models** is not trimmed.

## Settings

**Settings › Brain** holds:

- **Embeddings**: the account, the on/off switch, status and **Embed the rest**.
- **Auto-context**: on for new chats, notes and tokens per prompt, and the minimum similarity.
- **Digests**: each kind on or off.
- **Learning from its own work**: episodic notes and voice examples on or off.
- **Nightly consolidation**: on or off, its schedule, and the budget per run.

The Metrics page has a **Brain** panel; see [Metrics](metrics.md#brain).
