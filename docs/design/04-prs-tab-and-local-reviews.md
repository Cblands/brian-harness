# Addendum 2026-09-28: PRs tab with local AI reviews (Phase 1.6)

_Written 2026-09-28._

A read-only slice of Phase 6 pulled forward, plus the first real brain artifact. Nothing is
posted to GitHub; reviews are drafted locally for the user to read.

## Requirement
- **PRs** nav entry showing open PRs authored by me and open PRs from my team.
- Badges per row: **pending** (review required, no decision yet), **approved**,
  **changes requested**, plus **requested** when my review is requested. Also show draft
  state and CI rollup (pass/fail/pending) since they're free from the same query.
- For PRs not authored by me: a **Review** button that runs a code review with a new
  built-in persona **Code Review Engineer** and links the resulting Markdown review to the
  row, stored locally in the brain for me to read.

## GitHub access
- Use the `gh` CLI as a subprocess (already authenticated: `gh auth status`; scopes
  `repo`, `read:org`). No OAuth app, no stored token. Resolve the binary via the same
  shell-env lookup used for `claude`/`codex`. If `gh` is missing or logged out, the PRs tab
  shows a setup card ("install gh, run `gh auth login`"), and an inbox item is raised once.
- Identity from `gh api user --jq .login`; never hardcode a username (portability test
  must keep passing).
- Queries (each `--state open --json number,title,url,repository,author,isDraft,
  createdAt,updatedAt,reviewDecision,labels`; `--limit 100`):
  - mine: `gh search prs --author @me`
  - requested of me: `gh search prs --review-requested @me`
  - team: one query per configured teammate `--author <login>`, plus one per configured
    team slug `--review-requested <org>/<team>`, optionally scoped with `--owner <org>`.
  - Per PR, enrich with `gh pr view <url> --json reviewDecision,reviews,statusCheckRollup,
    additions,deletions,changedFiles,headRefName,baseRefName,mergeable`.
- **Settings › GitHub**: teammate logins (list), team slugs (list), owners/orgs filter,
  poll interval (default 3 min), max diff size for reviews (default 60k characters).
- Poll on croner (introduce the `Monitor { poll() }` interface here; P4/P5 monitors reuse
  it). Dedupe by `(repo, number)`; track `pr_updated_at` so re-review is offered when the
  head changes after a review was written.

## Data
- `prs(id TEXT PK /* repo#number */, repo, number, title, url, author_login, is_mine,
  is_draft, review_decision, my_review_requested, ci_state, additions, deletions,
  changed_files, head_ref, base_ref, head_sha, created_at, updated_at, last_seen_at,
  closed_at)`.
- `pr_reviews(id, pr_id, head_sha, note_id, account_id, model_id, persona_id, status
  running|done|error, error_text, created_at)`.
- **Brain bootstrap**: create `brain_notes(id, kind, title, body, source_ref, created_at,
  updated_at)` + FTS5 `brain_notes_fts` now, with `kind='review'` as the first kind. No
  embeddings, no digests yet; P3 extends this table rather than replacing it.
  `source_ref` = the PR URL. Reviews are viewable in-app with the existing Markdown
  component and searchable from Search.

## Review flow
1. Fetch `gh pr view --json title,body,author,baseRefName,headRefName,files,commits` and
   `gh pr diff <url>`. If the diff exceeds the configured max, include the file list with
   per-file +/- counts and the largest files' diffs up to the cap; state the truncation in
   the prompt so the review says what it did not see.
2. Run one turn through the orchestrator on the user-chosen account/model (default: the
   conversation defaults; picker in the Review button's dropdown) with persona
   **Code Review Engineer**. Use the same account policy and usage/budget recording as chat.
3. Store the Markdown output as a `brain_notes` row, link via `pr_reviews`, mark the PR row
   with a "Review ready" badge, raise an inbox item (kind `pr_review_ready`, click opens the
   review), `track('pr_review_drafted', {refId: pr.id, accountId, modelId})`.
4. Re-review is a new `pr_reviews` row; the row shows the latest and a count of prior ones.

## Persona seed: Code Review Engineer (built-in, editable, not deletable)
System prompt (seed text; keep it as a file `src/main/personas/code-review-engineer.md`):
- Role: senior engineer reviewing a teammate's PR for a local reader who has not read it.
- Output strict Markdown with sections: **Summary** (3 sentences: what changes, why, risk
  level low/medium/high), **Findings** ordered by severity (blocker / should fix / nit),
  each with `path:line`, the problem, why it matters, a concrete fix; **Questions for the
  author**; **Test coverage** (what is and isn't covered); **Verdict** (approve / request
  changes / needs discussion) with one-line rationale. **Not reviewed** listing truncated
  files if any.
- Rules: cite only lines present in the diff; no style nits when a formatter is evident;
  prefer fewer, higher-confidence findings; flag security, data loss, migrations, and
  concurrency explicitly; never rewrite the whole PR.

## View
- Two sections: **Mine** and **Team**, each a table: repo#number, title (link opens in
  browser), author, age, badges (pending / approved / changes requested / requested /
  draft / CI), size (+/−), and for team rows the **Review** button or "Review ready · open"
  plus a re-review affordance when `head_sha` changed.
- Filters: repo, only-requested-of-me, hide drafts. Manual **Refresh** button.
- Review reader: right-side panel or route `view: 'prReview'` rendering the note with a
  link back to the PR.

## Autonomy and scope
- Read-only. Posting the review to GitHub, approving, or commenting are WR actions that
  arrive in Phase 6 through proposals. Do not add a "post" button now.
- Metrics: `pr_review_drafted` already declared; add `pr_review_opened` (user viewed it).

## Verify
- Fresh profile with `gh` logged out: PRs tab shows the setup card; no crash.
- Configure one teammate and one team slug: Mine and Team populate within one poll;
  badges match `gh pr view --json reviewDecision` for three sampled PRs.
- Click Review on a team PR: a Markdown review appears within the turn, is searchable in
  Search, shows in Inbox, and Metrics increments `pr_review_drafted`; Usage records the
  turn's tokens on the chosen account.
- Push a new commit to that PR: after the next poll the row offers re-review.
- Portability test still passes (no login hardcoded).

## PR inbox notifications (added to Phase 1.6)
The poller diffs each PR against its stored row and raises inbox items for changes that
need the user. Every item deep-links to the PR row; opening the PR in the browser or
clicking "seen" resolves it. Dedupe key `(pr_id, event_kind, marker)` so the same event
never fires twice.

On **my PRs** (`is_mine`):
- `pr_approved` — a review with state APPROVED appeared (marker: review id).
- `pr_changes_requested` — a CHANGES_REQUESTED review appeared (marker: review id).
- `pr_new_comment` — new review comments or issue comments since last poll, batched per
  poll into one item ("3 new comments from alice, bob") (marker: newest comment id).
  Comments authored by me are ignored.
- `pr_ci_failed` — CI rollup moved to FAILURE (marker: head_sha). Not raised for PENDING.
- `pr_merge_conflict` — `mergeable` became CONFLICTING (marker: head_sha).
- `pr_merged` / `pr_closed` — informational, low priority, auto-resolves after 24 h.

On **team PRs**:
- `pr_review_requested` — my review was requested (new PR or newly assigned).
  Default ON.
- `pr_new_team_pr` — a teammate opened a PR I'm not requested on. Default ON
  (Settings › GitHub toggle to turn off if noisy).
- `pr_review_ready` — an AI review I triggered finished (already specified).

Data: extend `prs` with `comment_count`, `review_comment_count`, `last_comment_id`,
`last_review_id`, `mergeable`. Fetch via `gh pr view --json reviews,comments,
statusCheckRollup,mergeable` on rows whose `updated_at` advanced since last poll only,
to stay well under API limits. First poll of a newly seen PR records baselines and raises
nothing except `pr_review_requested`.

Metrics: track `pr_notification` with `meta.kind` for each raised item.

Verify additions: approve one of my PRs from another account → inbox item within one poll;
comment twice → one batched item; push a failing commit → `pr_ci_failed` once; re-poll →
no duplicates.
