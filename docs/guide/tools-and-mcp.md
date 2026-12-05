# Tools and MCP servers

A tool is something a model can call during a turn: fetch a web page, search the brain, list
pull requests, query logs. Brian keeps one registry of tools and offers the same tools to every
kind of account. This page lists the built-in tools, explains how subscription accounts reach
them through Brian's own MCP server, and shows how to connect external MCP servers. (MCP is the
Model Context Protocol, a standard way to offer tools to a model.)

## Using tools

- **In chat**, the composer's **Tools** control picks tools per conversation, grouped by source.
  The choice is remembered on the conversation. Calls and results appear in the transcript as
  collapsible blocks.
- **Agents** pick their tools from the same list in the agent editor.
- **Reviews, pipelines, investigations and discussions** are given their own fixed sets.

A model is offered only the tools selected for its turn.

## Read-only tools and writes

Every tool is either read-only or a write.

- A **read-only** tool runs whenever a model calls it.
- A **write** has a [task kind](autonomy.md). Calling it does not run it: it creates a proposal,
  and the autonomy dial decides what happens. At Observe the call is refused. The model is told
  when an action is waiting for approval.

## Built-in tools

| Tool | What it does |
| --- | --- |
| `web_fetch` | Fetches a public web page and returns its readable text, up to 50,000 characters |
| `brain_search` | Searches brain notes, optionally by kind |
| `brain_get` | Reads one brain note in full |
| `brain_put` | Saves a note to the brain. A write, under `brain.write`. |
| `prs_list` | Lists the open pull requests Brian tracks, with review decision, CI and merge state |
| `pr_get` | Details of one tracked pull request |
| `pr_diff` | The numbered diff of a tracked pull request. Given a path it returns those files; without one, a small diff comes whole and a large one as the list of changed files. |
| `pr_comments` | Unresolved review threads on a tracked pull request |
| `metrics_summary` | How much Brian has been used in a period |

The on-call log tools (`aws_cli`, the `cw_*` tools, the `nr_*` tools, `alert_notes` and
`alert_logs`) are in the same registry and are described in [On-call](on-call.md#log-tools).
Pipelines and discussions also use `repo_read`, `repo_grep`, `repo_list`, `repo_diff` and
`run_tests`, which are bound to one checkout and are not offered in ordinary chats.

Rules that apply to every tool:

- Inputs are validated before the tool runs.
- Each call has a 60-second timeout.
- Every call is counted on the [Metrics](metrics.md) page.

`web_fetch` accepts only `http` and `https` addresses. It refuses loopback, private and
link-local addresses and the addresses of the network this Mac is on, and checks again on every
redirect, following at most 5.

## How each account kind runs tools

- **API-key accounts** run tools inside the app through the provider's own tool calling
  (Anthropic Messages, OpenAI Responses, or Chat Completions for OpenAI-compatible providers). A
  turn may make up to 25 tool calls, after which the model must answer.
- **Subscription accounts** reach the same registry through Brian's MCP server, described next.

Tool calls and results are stored in the message in order, and later turns on any account see
them replayed as short bracketed notes.

## Brian's MCP server

Claude Code and Codex cannot call into the app directly, so Brian runs an MCP server inside the
app and points them at it. They connect to it over a local connection on `127.0.0.1`; nothing
else is started.

- Each turn gets its own token. The token is bound to that one turn and lists only that turn's
  tools.
- Claude Code reads the token from a file that only your user can read, and Codex from its
  environment. It is never passed on a command line.
- Because every call lands in the app, writes become proposals and the autonomy dial applies
  exactly as it does for API-key accounts.

You do not configure this server. If it is unavailable, a subscription turn runs without tools
and says so.

## External MCP servers

**Settings › Tools & skills › MCP servers** connects servers that give models extra tools, such as
an issue tracker or your own scripts. Once a server is added, its tools can be picked in any chat
or agent, on every account. Subscription accounts reach them through Brian's server, so Brian
keeps every credential.

### A server that runs on your Mac

1. Under **Add server**, give it a short name and choose **Local command (stdio)**.
2. Enter the **command** that starts it (usually `node`, `npx` or `uvx`) and its **arguments**,
   one per line. Paths must be absolute; `~` is not expanded.
3. Add an environment variable for each credential the server needs, and tick **secret** for
   tokens and passwords. Secret values are encrypted with the macOS Keychain and never shown
   again. Brian does not start servers in their own folder, so a server that normally reads a
   `.env` file will not find it: copy the values it needs here.
4. Click **Add**. Brian shows the command in a dialog of its own and asks before it runs it. The
   server then connects and lists its tools, all switched off. If it shows *error*, the message
   under it says why.

### A remote server with sign-in

1. Choose **Remote (HTTP, OAuth)** and paste the server's URL.
2. Click **Log in** on its card. Your browser opens the service's sign-in page. After you
   approve, Brian shows the server as connected, with its tools switched off.

Sign-in uses OAuth with PKCE, dynamic client registration and refresh tokens, and the redirect is
caught on `127.0.0.1`. Tokens and client secrets are encrypted with the Keychain.

The server names its own sign-in page. Brian opens it only when the address is `https`, or `http`
on this Mac; for any other address the sign-in stops with an error and no browser opens.

A sign-in belongs to the address it was made for. If you change a server's URL, or switch it
between a local command and a remote server, Brian deletes its tokens and its registration, and
you log in again. A token is also stored with the address it came from and is checked against the
server's address each time it is read, so it is never sent anywhere else.

Brian never opens a browser in the background. A server that needs sign-in, or whose token
expired or was revoked, shows **needs login**, with a banner on the page and one inbox item. Its
tools are unavailable until you log in; a call to one returns a clear error.

### Importing a configuration

**Import from JSON** accepts a `{"mcpServers": {…}}` block, as found in a `.mcp.json` file or a
server's README. Environment values whose names look like credentials are stored as secrets.
When the block has servers that run a command, Brian lists the commands in its own dialog and
asks before it runs them.

### Turning tools on

A server's tools start switched off, and each one starts ticked as a **write**. Nothing a server
offers reaches a model until you turn it on. In the server's tool list:

1. Read the tool's description. It is the server's own text, and it is what the model is told
   about the tool.
2. Tick **On** for the tools you want. They join the registry as `<server>__<tool>`.
3. Leave **write** ticked on every tool that changes something: creates, edits, comments,
   transitions, posts or deletes. Untick it only on a tool that just reads.

- A write's calls become proposals under the task kind `mcp.<server>.<tool>`, which starts at
  Observe. At Observe the call does not run, so raise the level in **Settings › Autonomy** for
  the writes you want to use.
- A tool with **write** unticked runs whenever a chat or agent calls it.
- A server can label its tools as read-only or destructive. Brian does not use those labels,
  because the server writes them.

**When a server changes a tool.** Brian remembers the description and inputs each tool had when
you turned it on. If a later connection lists the tool with a different description or different
inputs, Brian switches it off, ticks **write** again, marks it *changed* and adds an inbox item.
Read the new text and turn the tool on again if you still want it. A tool the server adds later
arrives switched off and marked *new*. Each tool's row has **What a model is told about its
arguments**: the names and descriptions of its inputs as the server sent them, which a model
reads like the description. It is open for a tool marked *new* or *changed*.
