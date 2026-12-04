# Discussions

A discussion is a chat with the agent behind one of its outputs. Use it when you want to question
a finding, give the agent a fact it did not have, or ask it to look at something again, and then
have it rewrite its output with what the two of you established.

## Starting a discussion

Click **Discuss** on any of these:

- an on-call investigation or a fix plan;
- a pull request review or a comment review;
- a pipeline note (a review, validation, fix report or CI failure);
- a thread on the [review follow-up](pull-requests.md#review-follow-up) page;
- any other note an agent wrote.

Clicking it again continues the same chat; the button then reads **Continue discussion**.

## What the agent is given

The chat starts with one short opening, shown collapsed as "Context given to the agent" and sent
in the system prompt on every turn. It says:

- what is being discussed;
- where the output is: it is linked as a brain note, which the agent reads with `brain_get`, and
  is not pasted into the prompt;
- the small structured parts that are not in the note, such as a review's draft comments or a fix
  plan's data;
- which tools fetch the inputs.

The discussion runs on the persona, account and model of the original run. You can change the
account and model per turn, as in any chat.

## Tools in a discussion

The agent gets the tools of the original run, and all of them are read-only.

- **Investigations** get the investigator's log tools, with its tool-call limit applied per turn.
- **Code** (reviews, pipeline notes, fix plans) gets `repo_diff`, `repo_read`, `repo_grep` and
  `repo_list` over a read-only checkout of the pull request's head or of the fix plan's
  repositories. The checkout is made on the first turn and removed after 6 idle hours; it comes
  back on the next turn. When the pull request gets new commits, the next turn reads the new
  head.
- **`run_tests`** is added on your own pull requests when the repository has a test command. It
  is never offered on someone else's pull request: the branch decides what the test command
  runs, so running it would run their code on your Mac.

There is no shell and no git, so the agent reads files instead of pulling.

## Update findings

**Update findings**, in the bar above the chat, has the agent rewrite its output in the original
format with what the discussion established.

The result is always a **new** output next to the original, never an edit of it:

| Discussing | Update findings produces |
| --- | --- |
| An investigation | A new investigation of the same alert, marked as coming from a discussion |
| A pull request review or comment review | A new review of the same head commit |
| A fix plan | A new fix plan |
| A pipeline review or validation | A new pipeline report |
| A follow-up thread | A rewritten draft reply |

The new output stays local. Nothing is acknowledged, noted, closed, posted or planned from it by
itself. You act on it from its own page as usual. The bar lists the versions the discussion has
produced.

## Limits

- Nothing running is interrupted. An output cannot be discussed or updated while its run, or the
  pipeline run it belongs to, is still going.
- Fix reports, CI failures and conflict resolutions can be discussed but not updated.
