# Addendum 2026-09-28: Changes decided in conversation (settled, implemented)

_Written 2026-09-28, with entries added on 2026-09-29._

Decisions made in chat while building Phases 1–1.6, recorded here so they carry the same
weight as the sections above. Treat them as settled; do not revert them as "deviations".
Details and rationale: README.md; history: CHANGELOG.md and the git log.

## Product and UI
- **Name**: the app is **Brian** (bundle id `app.brian.desktop`). The data folder keeps its first
  name so existing accounts and CLI logins carry over.
- **Icon**: a folded paper crane on an indigo tile (`build/icon.svg`, rendered by `npm run icon`);
  the same crane replaces the app name in the title bar.
- **Window**: an opaque, full-width title bar in its own layout row (drag from anywhere along
  the top; content never scrolls under it).
- **Appearance**: Auto / Light / Dark switch (sidebar + Settings › General) via `nativeTheme`.
- **Names are editable in place** for accounts and providers.
- **Markdown** rendering includes tables.

## Accounts, usage and failover
- **Usage sync**: subscription limits are read per account (Claude: `claude -p "/usage"`, which
  costs no tokens; Codex: the newest rate-limit entry in the account's own session log) at
  startup, every 10 min (setting), after subscription turns, and on demand.
- **Limit-aware failover**: Auto routing skips a subscription at ≥ 95% (setting) of any limit
  that applies to the turn's model (per-model weekly limits only apply to that model) and tries
  the one with the most headroom first. A picked account is still tried first if under the
  threshold.
- **Admin keys** (optional, per Anthropic/OpenAI API account) show provider-reported
  organization spend; display only, never counted toward per-account budgets.
- **Prices** stay a local table (no provider publishes a pricing API); built-in model prices
  update with app releases unless edited by the user.

## PRs tab (extends Phase 1.6)
- **Default view**: PRs **active in the last 7 days** (opened or any activity) with **drafts
  hidden**; both are filters the user can widen.
- **Teams**: Settings › GitHub lists the user's `gh` teams as checkboxes. **Members of selected
  teams are auto-subscribed** (fetched from GitHub, cached 12 h, refreshed on selection change;
  switchable). People can also be added by hand.
- **Stars**: starring a person (☆ next to an author, or in the People list) puts their PRs in a
  **Starred** section above Team and always subscribes to them.
- **Unresolved** column: open review-thread counts on every PR.
- **Comment reviews on my PRs** (button when unresolved > 0): built-in **PR Comment Resolver**
  persona produces a Markdown doc whose first section is **Recommended actions** (per thread:
  reply / reply and resolve / resolve / code change / no action, with exact reply text), then
  findings. Stored as a `brain_notes` row (kind `comment_review`) and announced in the Inbox.
- **Perform actions**: the user edits/ticks the recommended actions and confirms; Brian posts
  replies and resolves threads as the `gh` user. Code changes are never made (those rows post
  only their reply); the only code agent so far is conflict resolution (below).
- **Notifications**: drafts don't raise "new team PR"; a draft marked ready for review does.
- **Bot PRs** (Dependabot, Renovate, …) are excluded by default, with an opt-in switch in
  Settings › GitHub; PRs first seen because a filter widened don't raise "review requested".
- **Review persona rule** (Code Review Engineer): deep-dive every issue to confirm it before
  reporting; include only very high-confidence findings.
- **Agent reviews** (default): Claude Code in a read-only worktree at the PR head (Read, Glob,
  Grep, read-only git; no edits or network) confirms issues outside the diff; other accounts
  or the *Diff only* setting review the diff in one turn. Line-tied questions become inline
  comments tagged "question". Diff cap 200k (was 60k), source files first. Review effort
  setting (default high) for Claude Code in reviews, comment reviews and conflicts.
- **CLI versions**: Opus 5.5 needs Claude Code 2.1.280+; Homebrew's `claude-code` cask
  follows the stable channel and can lag, `claude-code@latest` follows latest. Settings ›
  General shows the versions Brian runs and the right update command.
- **Inbox noise hotfix implemented (2026-09-29)** as specified in
  [the addendum](09-inbox-noise.md), with these
  calls: direct vs team requests come from the review-request timeline (not a second
  search); an unknown or failed lookup counts as direct; "off" beats the starred switch;
  "Review comments" on the bot row marks that row read; starred teammates' PRs now get
  activity fetches (approvals/comments). The addendum's Verify items for auto-resolve on
  merge and quiet hours belong to the Phase 2 inbox work and are not implemented.
- **Deferred (noted 2026-09-29)**: choosing the number of agents per review (several runs
  merged into one draft; runs vary a lot, see the 60k vs 200k comparison on one large PR),
  and Brian making comment-review code changes itself (the copyable coding-agent prompt on
  comment reviews is the stopgap). The diff cap stays 200k.
- **Postable reviews**: each local review also produces a draft GitHub review (overall
  comment, one inline comment per finding anchored to a diff line, recommended event). The
  review page shows it as an editable **Proposed review**; **Post review** submits it as the
  user's GitHub review (write switch + confirm + audit; Pending option). Lines GitHub can't
  anchor fall back to file-level comments or the overall comment.
- **Merge state is its own badge**, separate from the review decision (an approved PR can still
  be unmergeable): mergeable / mergeable · checks failing / behind base / blocked / conflicts,
  from GitHub's `mergeStateStatus`.
- **Actions column** replaces the Review/Comments columns: review (team PRs); review comments,
  resolve conflicts, merge, close (my PRs), plus links to finished results.
- **Conflict resolution on my PRs** (click the *conflicts* badge, or *Resolve conflicts* ▾):
  base merged into the PR branch in a separate git worktree (the user's checkout is never
  touched; optional per-repo mapping to an existing clone, else Brian's own partial clone),
  a Claude Code agent (Claude subscription account; file tools plus read-only git, no network)
  fixes the conflicted files, Brian verifies no markers remain and commits locally, and the
  report (agent summary + `git show --remerge-diff`) is a `brain_notes` row (kind
  `conflict_resolution`). **Push** is a separate, confirmed, audited plain push (never
  forced; fails if the branch moved). This is a deliberately narrow early Phase 6 code agent.
- **Merge / Close** on my PRs: confirmed, audited, write switch required; Merge only offered
  when GitHub reports the PR mergeable and uses the repo's default merge method.
- **Processes tab** (was "Ongoing"): every background job with Running / Pending / Failed /
  Completed sections, persisted with per-process logs (steps, failover attempts, errors with
  how-to-fix hints, the conflict agent's messages and tool calls). Stop/Cancel and Retry; a
  concurrency limit of 3 model/agent jobs (the rest Pending). Stop is also on the PR row and
  the review/report pages; stopped jobs never push or post.
- **Command-line tools card** (Settings › General): path, version and update command for
  claude, codex, gh and git as Brian resolves them; flags a CLI a recent failure said is too
  old. Read-only: Brian never updates tools.
- **PR table layout**: fixed column widths and a status-line + buttons Actions cell, so state
  changes never reflow the table; failures link to their process log ("why?").

## Write safety (ahead of the Phase 2 proposals queue)
- Per-integration **write switch**, off by default ("Allow Brian to post to GitHub"); it covers
  posting reviews, comment replies, resolving threads, pushing conflict resolutions, merge
  and close.
- Writes happen only for actions the user explicitly ticks and confirms (act_with_approval).
- Every write is recorded in `audit_log`; completed actions are never repeated.

## Implementation decisions (also listed in README ["Deviations"](../decisions.md))
- vite 7 (electron-vite 5 doesn't support 8); Node 24.
- claude CLI uses `--system-prompt` (replace) and `--setting-sources project`; codex uses
  `--ignore-user-config`, `-c sandbox_mode`, persona via `developer_instructions`.
- Models keyed by `(provider, id)`; custom OpenAI-family providers use Chat Completions.
- GitHub via `gh api graphql` (batched `nodes(ids:)`, adaptive page size, OR-combined author
  searches within the 256-char limit) rather than `gh search prs` + per-PR `gh pr view`.
- First GitHub poll records baselines only; "new team PR" only for PRs opened since the last poll.
