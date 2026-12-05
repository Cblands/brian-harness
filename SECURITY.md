# Security policy

Brian reads text that strangers wrote, runs code from pull requests in a sandbox, and can act on
GitHub and on an alert provider as its user. Reports of ways around its limits are welcome.

## Reporting a problem

Do not open a public issue for a security problem. Use **Report a vulnerability** on the
**Security** tab of this repository, which opens a private advisory that only the maintainers
can read.

A report is easiest to act on when it says:

- the commit you built, and your macOS version;
- what an attacker controls (a pull request, an alert, a web page, an MCP server, a config file);
- what you did, what happened, and what you expected the limit to be;
- a file or a few commands that reproduce it, if you have them.

You will get an answer in the advisory. There are no published builds, so a fix is a commit on
`main`, and the advisory is published when the fix is in.

## What counts

The [threat model](docs/security.md#threat-model) says what Brian protects and from whom. A way
for content from outside to do one of these is a vulnerability:

- run code on the Mac outside the sandbox;
- read a credential, or a file outside the folders a run was given;
- write to GitHub, an alert provider or an MCP server without the approval its autonomy level
  requires;
- send data off the Mac by a path the documentation does not name.

So is a way for the app's own window, or a page in a browser, to make the main process do
something it should have asked about first, and a test switch that still works in a build made
with `npm run dist`.

## What does not

- Anything listed in [Known gaps](docs/known-gaps.md) or under
  [What this does not stop](docs/security.md#what-this-does-not-stop). These are known and
  documented; an idea for closing one is welcome as an ordinary issue.
- An attack that needs a program already running as the user, or the user's unlocked Mac.
- A model following instructions in text it read, where nothing came of it: the limits are meant
  to hold when the model is steered. What matters is whether one of the four things above
  happened.
- The test switches in a build from source (`npm run dev`, `npm run build`), which work only when
  the app is started with `BRIAN_TEST=1`.
