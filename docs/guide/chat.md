# Chat

The Chat page is a conversation with a model, where the provider, account and model can change on
any turn. Use it for ordinary questions, and for work that needs Brian's tools, your skills or
notes from the brain.

## Starting and managing conversations

- **New chat** (or Command-N) starts a conversation. Type a message and press Enter to send;
  Shift+Enter adds a new line.
- **Stop** ends a turn that is running.
- **Archive** hides a conversation from the list, and **Delete** removes it.
- Conversations that Brian creates for its own work (reviews, comment reviews, pipeline passes,
  investigations and the daily briefs) are archived, so they do not clutter the list. You reach
  them from the review, alert or note they belong to. Each agent has its own conversation, named
  "Agent: &lt;name&gt;".

## Choosing the account and model

Two pickers under the composer apply to the next turn:

- **Account.** *Auto account (subscriptions first)* lets Brian choose. If you pick an account, it
  is tried first, and [failover](providers-and-accounts.md#how-an-account-is-chosen-for-a-turn)
  still applies if it cannot serve the turn.
- **Model.** The list shows the enabled models of the chosen account's provider, or of every
  provider when the account is on Auto. *Default model* leaves the choice to the account. With
  both pickers on their defaults the turn goes to the Anthropic provider.

Each message records the account and model that served it, and shows a notice when the turn was
moved to another account.

### Switching mid-conversation

The new model always gets the earlier conversation.

- API-key accounts send the whole transcript on every turn.
- A subscription account continues its own command-line session when it also served the previous
  turn, even if only the model changed. Otherwise a new session starts with the transcript
  replayed into it.
- A model's hidden reasoning is not carried across, and any change of model or account starts a
  new prompt cache.
- If the replayed conversation is too long for the new model's context window, the oldest middle
  messages are left out and the turn shows a notice. See
  [Brain › Context cost](brain.md#context-cost).

Tool calls and their results are stored in the message in order. Later turns, on any account or
model, see them replayed as short bracketed notes.

## Personas

A persona is a reusable system prompt. Pick one per conversation from the **Persona** menu at the
top of the chat, and create or edit them on the **Personas** page. Two ship with Brian: *Default*
(empty) and *Concise engineer*. Built-in personas for reviews and investigations appear on the
same page and can be edited but not deleted.

The system prompt of every turn is assembled in a fixed order: a short base prompt, then your
[profile](brain.md#profile), then the persona.

## Tools, skills and brain context

Three controls in the composer are remembered per conversation:

- **Tools** picks the tools the model may call, grouped by source: Brian's built-in tools,
  on-call log tools, and tools from external MCP servers. Calls and results stream into the
  transcript as collapsible blocks. A tool marked as a write follows the
  [autonomy dial](autonomy.md); at Observe it does not run. See
  [Tools and MCP servers](tools-and-mcp.md).
- **Skills** picks skills and provider tools. The control is off while the `skills.use` task kind
  is at Observe. Files a skill produces appear as chips that open them. See [Skills](skills.md).
- **Brain** turns automatic context on or off. When it is on, Brian adds the most relevant brain
  notes to each message, and the turn shows a collapsible **Context used** strip naming them. See
  [Brain › Automatic context](brain.md#automatic-context).

Each turn lists how many tools it was offered and notes any it had to skip: a tool that is
unknown or disconnected, or one that the serving account cannot run.

## How a chat turn runs on each account kind

- **API-key accounts** call the provider's API directly. A turn may make up to 25 tool calls,
  after which the model must answer.
- **Claude subscription accounts** run Claude Code with its coding-agent system prompt replaced
  by Brian's chat prompt, in an empty working folder, with none of Claude Code's own tools unless
  the turn uses skills (see [Skills](skills.md)). Your own Claude Code hooks and plugins do not
  run.
- **ChatGPT subscription accounts** run Codex with its command tool switched off and without your
  Codex configuration. On an account with skills the command tool stays on, because Codex reads
  skill files with it; it can read the skills folder only and has no network.

Subscription accounts reach Brian's tools through its MCP server, and only the tools selected
for the turn are offered.

## When a turn fails

If no account can serve a turn, or every account fails, the turn ends with the error and an inbox
item says why. A failed account that needs a login or a valid key gets its own inbox item, which
opens **Settings › Accounts**.

## Search

The **Search** page (Command-K) runs a full-text search over conversations, messages and brain
notes. A result opens the conversation at the matching message, or the note. Search over notes
with ranking by meaning is on the [Brain](brain.md#search) page.
