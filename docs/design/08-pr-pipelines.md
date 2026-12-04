# Phase 2.5 brief (2026-09-29) — PR pipeline on my own PRs

_Written 2026-09-29._

_Implemented 2026-10-01. README "PR pipelines" and ["Deviations"](../decisions.md) are authoritative where they differ._
Automates the owner's current hand-carried loop: review → validate the review (N passes)
→ apply confirmed fixes → watch CI and comments → repeat, with merge left to the human.
Depends on Phase 2 (autonomy dial, proposals, agents, tool registry, jobs). Team PRs keep
the single-shot review from 1.6; pipelines run **only on PRs where `is_mine`**.

Decisions: coding stage may use **Claude Code or Codex** accounts; every stage defaults to
**manual approve**; **merge stays at approval** unless the owner raises `github.merge`;
pipelines are **one global default plus per-repo overrides**; runs start from a **Start
button** by default with an opt-in auto-start when the monitor first sees my PR.

## Reuse
- Worktree + CLI agent + verified commit + confirmed push: generalise
  `src/main/integrations/github/conflicts.ts` into `src/main/code/worktreeAgent.ts`
  (clone/fetch, worktree per PR under userData, run a CLI account with tools in it, verify,
  commit, push via proposal). Both conflict resolution and the apply stage use it.
- Reviews (`reviews.ts`, fenced `brian-review` JSON), comment reviews, PR monitor events,
  `jobs.ts` for progress/stop, `brain_notes` for artifacts, proposals for every write.

## Data
- `repos(id, github_slug PK-ish, local_path, default_branch, test_command, lint_command,
  setup_command, pipeline_id, created_at)` — introduced here (Phase 6 extends it).
  Settings › Repos: add by slug, detect local clone or make a partial clone, set commands.
- `pipelines(id, name, is_default, stages_json, max_fix_cycles INTEGER DEFAULT 2,
  auto_start INTEGER DEFAULT 0, diversity INTEGER DEFAULT 1, budget_usd, created_at)`.
- `pipeline_runs(id, pipeline_id, pr_id, status running|paused|waiting_approval|done|
  failed|stopped, current_stage, cycle, cost_usd, started_at, finished_at, summary)`,
  `pipeline_stage_runs(id, run_id, stage_index, stage_kind, pass, status, process_id,
  note_id, proposal_id, findings_json, started_at, finished_at)`.
- `stages_json` is an ordered list of
  `{ kind, personaId, providerId, accountId, modelId, autonomy_override?, pause: bool,
     tools: string[], skills: string[], params }` with kinds:
  - `review` — params `{ passes: [{personaId, modelId, ...}], stopWhenNoNewConfirmed: true,
    maxPasses }`. Pass 1 = reviewer (Code Review Engineer). Pass k>1 = **validator**: gets
    the previous pass's findings JSON + diff + read tools (`pr_diff`, `repo_grep`,
    `repo_read`) and, when the repo has `test_command`, a checkout with `run_tests` (read-only
    worktree). Emits per finding `{id, verdict: confirmed|dismissed|modified, reason,
    proposedFix}`; new findings allowed but flagged `new`. Stops early when a pass confirms
    nothing new. Default passes = 2.
  - `apply` — coding stage: worktree agent on the PR branch, input = confirmed findings
    (structured) + review md; must run `test_command` before committing; output = commit(s)
    + push **proposal** (`github.push`) + a fenced `brian-apply` block listing what was
    fixed / skipped and why. Skipped findings go back into the next review cycle as context.
  - `ci_watch` — waits for the PR's check rollup; on FAILURE fetches failing run logs via
    `gh run view --log-failed`, hands them to a coding turn in the worktree, pushes as
    proposal; counts toward `max_fix_cycles`.
  - `comments` — on each `pr.new_comment` for the PR: existing comment review → replies and
    resolves as proposals (`github.comment_actions`); findings with recommended action
    `code change` are queued into the next `apply` stage rather than a separate agent.
  - `gate` — explicit human pause with a message (e.g. "ready to merge?"). The default
    pipeline ends with `gate` + a `ready_to_merge` inbox item; merge itself is the existing
    `github.merge` proposal.
- Default pipeline: `review(2 passes) → apply → ci_watch → comments(listening) → review(1
  pass, validator only, on the new diff) → gate`. Loop `apply → ci_watch → review` at most
  `max_fix_cycles` times, then pause with "needs a human: N cycles without convergence".
- `diversity=1`: when a stage has no explicit model, pick a different provider/model from
  the previous stage where an enabled account allows; record the choice in the stage run.

## Orchestration
- `src/main/pipeline/engine.ts`: a state machine advancing `pipeline_runs`; each stage run
  is a `jobs.ts` job (`JobKind` `pipeline_stage`), so Ongoing shows and can stop it. Pauses
  (`pause: true` or a proposal awaiting approval) put the run in `waiting_approval` with an
  inbox item; approving resumes. Engine survives app restart: on boot, resume runs that
  were `running` by re-entering their current stage.
- Triggers: **Start pipeline** on my PR rows (choose pipeline); `auto_start` subscribes to
  `pr.new_team_pr`-equivalent for mine (`pr.opened_by_me`, add to the monitor) and
  `pr.ready_for_review`. Re-running on a PR that has a finished run starts a new cycle,
  keeping prior artifacts.
- Per-run budget: sum of `usage_events` for the run's turns; exceeding `budget_usd` pauses.
- Artifacts: every review/validation/apply report is a `brain_notes` row (kinds `review`,
  `validation`, `apply_report`) linked from the stage run; the PR row shows the pipeline
  status chip and a timeline drawer of stages with links.

## Autonomy mapping (all default manual)
`github.push`, `github.comment_actions`, `github.pr_review_post` (posting my own review of
my PR is off by default — internal artifact only), `github.merge` (hard default:
`act_with_approval`, shown inline in the pipeline editor with a warning when raised).
A stage's `autonomy_override` may only lower, never raise, the task kind's level.

## UI
- **Pipelines** section in Settings: list, editor with stage cards (drag to reorder, per
  stage persona/model/account/pause/tools), default toggle, per-repo assignment.
- PR row: Start / status chip / Pause / Stop; drawer with stage timeline, cost, artifacts.
- Ongoing tab: pipeline stage jobs appear like other jobs.
- Metrics: `pipeline_run`, `pipeline_stage` (meta kind/pass), `finding_confirmed`,
  `finding_dismissed`, `fix_cycle`, `pipeline_converged`, `pipeline_gave_up`. Metrics page
  gets a tile "review precision" = confirmed / (confirmed + dismissed).

## Verify
- Configure a repo with `test_command`; open a PR of mine with a deliberate bug and a
  failing test. Start the default pipeline: pass 1 finds the bug; pass 2 confirms it with a
  test run and dismisses at least one nit; apply stage commits a fix, tests pass, push
  proposal appears; approve → CI runs; comments stage replies to a seeded review comment as
  a proposal; final validator pass confirms nothing new; `ready_to_merge` inbox item;
  Merge remains a manual proposal.
- Set `max_fix_cycles=1` and make the fix impossible (test asserts contradiction): run
  pauses with the non-convergence message after one cycle.
- Quit the app mid-stage and relaunch: run resumes from the same stage.
- Team PR row shows no Start button. Portability and all prior tests pass.
