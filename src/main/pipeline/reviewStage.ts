import type { Finding, PipelineRun } from '@shared/pipelines';
import { oneLine } from '@shared/untrusted';
import type { PrRow } from '@shared/types';
import type { AgentVia } from '../code/worktreeAgent';
import { JobCancelled } from '../jobs/jobs';
import type { GhClient } from '../github/client';
import { diffLineMap } from '../github/diff';
import { readGitHubSettings } from '../github/monitor';
import { buildReviewPrompt, parseReviewDraft } from '../github/reviewPrompt';
import { REVIEW_PERSONA_KEY } from '../github/reviews';
import { checkoutPrHead, removeWorktree, type PrCheckout } from '../github/workspace';
import { overBudget } from './budget';
import { buildValidatorPrompt, confirmedOf, findingsFromDraft, findingsTable, parseValidation, runHow } from './findings';
import { chooseFor, modelPass, passMode, personaText, type PassMode } from './modelPass';
import { applyIndex, loopBack, stageRunsOf } from './runState';
import { beginStageRun, endStageRun } from './stageRuns';
import type { StageCheckout } from './tools';
import type { Outcome, PipelineEngineDeps, StageCtx } from './types';

export const VALIDATOR_PERSONA_KEY = 'review-validator';

/**
 * Review: a reviewer pass, then validator passes over its findings (or, as the final check, a
 * validator pass over what was applied). `checkouts` is where the running pass's checkout is
 * registered for the repo tools.
 */
export async function reviewStage(deps: PipelineEngineDeps, checkouts: Map<string, StageCheckout>, c: StageCtx): Promise<Outcome> {
  const { repos, gh } = deps;
  const { run, pr, stage, index } = c;
  const p = stage.params;
  const validatorOnly = !!p.validatorOnly;
  const maxPasses = Math.max(1, p.maxPasses ?? (p.passes?.length || (validatorOnly ? 1 : 2)));
  // Tests are offered to a pass only while Brian may run repository commands (code.run above Observe).
  const testCommand = deps.worktree.canRunCode() ? (repos.codeRepos.bySlug(pr.repo)?.testCommand ?? null) : null;
  const settings = readGitHubSettings(repos);
  // Passes of this stage already done in this cycle (after a restart, continue after them).
  const prior = stageRunsOf(deps, run, index).filter((s) => s.status === 'done');
  let findings: Finding[] = prior.at(-1)?.findings ?? (validatorOnly ? run.state.applied : []);
  let validated = prior.some((s) => s.pass > 1 || validatorOnly);
  let added = prior.length ? -1 : 0;
  const [details, diff] = await Promise.all([gh.prDetails(pr.url), gh.prDiff(pr.url)]);
  let checkout: PrCheckout | null = null;
  try {
    for (let pass = prior.length + 1; pass <= maxPasses; pass++) {
      const reviewer = pass === 1 && !validatorOnly;
      if (!reviewer && p.stopWhenNoNewConfirmed !== false && added === 0 && pass > 1) break;
      // The passes before this one have been paid for. Resume continues from here: finished passes are not repeated.
      const spent = overBudget(deps, run.id);
      if (spent) return { type: 'pause', reason: spent };
      const cfg = p.passes?.[pass - 1];
      const choice = chooseFor(
        deps,
        run,
        { providerId: cfg?.providerId ?? stage.providerId, accountId: cfg?.accountId ?? stage.accountId, modelId: cfg?.modelId ?? stage.modelId },
        false,
      );
      if (!choice) return { type: 'pause', reason: 'No usable account for the review stage (Settings › Accounts).' };
      const mode = passMode(deps, choice);
      const label = reviewer ? 'Reviewer' : validatorOnly ? 'Final validator' : 'Validator';
      const { sr, job } = beginStageRun(deps, c, { pass, choice, queued: true, label: reviewer ? 'Review' : 'Validate' });
      try {
        await job.ready;
        if (!checkout) {
          checkout = await checkoutPrHead(
            { repos, gh, userDataDir: deps.userDataDir, shellPath: deps.shellPath },
            pr,
            `pipe-${sr.id.slice(-6).toLowerCase()}`,
            (t) => job.progress(t),
          );
          job.log(`Checkout: ${checkout.worktree} at ${checkout.head.slice(0, 12)}`);
        }
        repos.stageRuns.update(sr.id, { repoPath: checkout.repoPath, worktreePath: checkout.worktree });
        const base = checkout.mergeBase ?? `origin/${pr.baseRef ?? 'main'}`;
        checkouts.set(sr.id, { cwd: checkout.worktree, testCommand, base });
        const persona = personaText(deps, cfg?.personaId ?? stage.personaId, reviewer ? REVIEW_PERSONA_KEY : VALIDATOR_PERSONA_KEY);
        const toValidate = findings.filter((f) => f.verdict !== 'dismissed');
        const prCheckout = checkout;
        const prompt = (via: AgentVia) => {
          // A large diff is read per file: repo_diff, or git in a Codex agent's own shell.
          const fetch = {
            how:
              mode.mode === 'agent' && via === 'shell'
                ? `\`git diff ${base} HEAD -- <path>\``
                : 'the `repo_diff` tool with {"path": "<path>"} (a list of paths reads several at once)',
            inlineMax: settings.inlineDiffChars,
          };
          return reviewer
            ? reviewerPrompt(pr, details, diff, settings.maxDiffChars, mode, prCheckout, testCommand, run, fetch, via)
            : buildValidatorPrompt({
                pr,
                findings: toValidate,
                diff,
                maxDiffChars: settings.maxDiffChars,
                final: validatorOnly,
                testCommand,
                access: mode.mode === 'agent' ? 'agent' : 'tools',
                via,
                skipped: run.state.skipped,
                fetch,
              });
        };
        const r = await modelPass(deps, c, sr, job, { mode, choice, prompt, persona, checkout, testCommand, label });
        repos.stageRuns.update(sr.id, { accountId: r.accountId, providerId: r.providerId, modelId: r.modelId });
        let doc: string;
        if (reviewer) {
          const parsed = parseReviewDraft(
            r.text,
            diffLineMap(diff),
            details.files.map((f) => f.path),
          );
          if (parsed.draft.parseError) throw new Error(`The review could not be read: ${parsed.draft.parseError}`);
          findings = findingsFromDraft(parsed.draft);
          added = findings.length;
          doc = parsed.doc;
          job.log(`${findings.length} finding${findings.length === 1 ? '' : 's'}`);
        } else {
          const v = parseValidation(r.text, toValidate, pass);
          if (v.parseError) throw new Error(v.parseError);
          const dismissedBefore = findings.filter((f) => f.verdict === 'dismissed');
          findings = [...dismissedBefore, ...v.findings, ...v.added];
          added = v.added.length;
          validated = true;
          doc = v.doc;
          const n = (verdict: string) => v.findings.filter((f) => f.verdict === verdict).length;
          job.log(
            `Verdicts: ${n('confirmed')} confirmed, ${n('modified')} modified, ${n('dismissed')} dismissed, ${n('unvalidated')} not covered; ${added} new`,
          );
          for (const f of v.findings) {
            if (f.verdict === 'confirmed' || f.verdict === 'modified')
              deps.tracker?.track('finding_confirmed', {
                refKind: 'pr',
                refId: pr.id,
                meta: { runId: run.id, findingId: f.id, verdict: f.verdict, final: validatorOnly },
              });
            else if (f.verdict === 'dismissed')
              deps.tracker?.track('finding_dismissed', { refKind: 'pr', refId: pr.id, meta: { runId: run.id, findingId: f.id, final: validatorOnly } });
          }
        }
        const note = repos.brainNotes.create({
          kind: reviewer ? 'review' : 'validation',
          title: `${reviewer ? 'Pipeline review' : validatorOnly ? 'Final validation' : `Validation (pass ${pass})`}: ${pr.repo}#${pr.number}`,
          body: `${doc}\n\n## Findings after this pass\n${findingsTable(findings)}`,
          sourceRef: pr.url,
        });
        endStageRun(deps, sr, job, { status: 'done', noteId: note.id, findings, summary: passSummary(findings, reviewer, added) });
      } catch (e) {
        endStageRun(
          deps,
          sr,
          job,
          { status: e instanceof JobCancelled ? 'stopped' : 'failed', errorText: e instanceof Error ? e.message : String(e) },
          e instanceof JobCancelled ? null : e instanceof Error ? e.message : String(e),
        );
        throw e;
      } finally {
        checkouts.delete(sr.id);
      }
      if (reviewer && findings.length === 0) break;
    }
  } finally {
    if (checkout) await removeWorktree(deps, checkout.repoPath, checkout.worktree).catch(() => {});
  }

  if (validatorOnly) {
    // The final check: anything still wrong (or new) means another fix cycle.
    const still = [
      ...confirmedOf(findings),
      ...findings
        .filter((f) => f.isNew && f.verdict === 'unvalidated')
        .map((f) => ({ ...f, verdict: 'confirmed' as const, reason: f.reason ?? 'New from the final validator' })),
    ];
    const queued = repos.pipelineRuns.get(run.id)!.state.pending;
    if (!still.length && !queued.length) return { type: 'next', state: { applied: [] } };
    return loopBack(
      deps,
      run,
      `the final check found ${still.length} problem${still.length === 1 ? '' : 's'}${queued.length ? ` and ${queued.length} queued comment change${queued.length === 1 ? '' : 's'}` : ''}`,
      applyIndex(run, index),
      [...still, ...queued],
      { applied: [] },
    );
  }
  // Without a validator pass, the reviewer's findings stand.
  const confirmed = validated
    ? confirmedOf(findings)
    : findings.map((f) => ({ ...f, verdict: 'confirmed' as const, reason: 'Not validated (single-pass review)' }));
  const queued = repos.pipelineRuns.get(run.id)!.state.pending.filter((f) => f.source !== 'review');
  return { type: 'next', state: { pending: [...queued, ...confirmed], skipped: [] } };
}

function passSummary(findings: Finding[], reviewer: boolean, added: number): string {
  if (reviewer) return `${findings.length} finding${findings.length === 1 ? '' : 's'}`;
  const n = (v: string) => findings.filter((f) => f.verdict === v).length;
  return `${n('confirmed') + n('modified')} confirmed, ${n('dismissed')} dismissed${added ? `, ${added} new` : ''}`;
}

function reviewerPrompt(
  pr: PrRow,
  details: Awaited<ReturnType<GhClient['prDetails']>>,
  diff: string,
  maxChars: number,
  mode: PassMode,
  checkout: PrCheckout,
  testCommand: string | null,
  run: PipelineRun,
  fetch: { how: string; inlineMax: number },
  via: AgentVia,
): string {
  const { prompt } = buildReviewPrompt(pr, details, diff, maxChars, {
    ...(mode.mode === 'agent' ? { agent: { baseRef: pr.baseRef ?? 'main', mergeBase: checkout.mergeBase, git: via } } : {}),
    fetch,
  });
  const intro = [
    'This is my own pull request. Brian’s PR pipeline will have each of your findings validated and the confirmed ones fixed by a coding agent; your draft review is an internal artifact and is never posted.',
    mode.mode === 'turn'
      ? `Read the PR head with the tools \`repo_read\`, \`repo_grep\`, \`repo_list\` and \`repo_diff\`${testCommand ? ', and run the tests with `run_tests`' : ''} to confirm every finding before reporting it.`
      : testCommand
        ? `You may run the repository's tests with ${runHow('run_tests', testCommand, via)} when a result settles a finding.`
        : '',
    run.state.skipped.length ? `A previous fix attempt skipped: ${run.state.skipped.map((s) => `${s.id} (${oneLine(s.reason, 500)})`).join('; ')}.` : '',
  ]
    .filter(Boolean)
    .join('\n');
  return `${intro}\n\n${prompt}`;
}
