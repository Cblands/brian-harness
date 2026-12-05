import { JobCancelled } from '../jobs/jobs';
import { agentVia, CODE_RUN_OFF, EDIT_TOOLS } from '../code/worktreeAgent';
import { effortArg } from '../github/jobLog';
import { readGitHubSettings } from '../github/monitor';
import { APPLY_SYSTEM, buildApplyPrompt, findingsTable, parseApply } from './findings';
import { AGENT_TIMEOUT_MS } from './helpers';
import { chooseFor, personaText } from './modelPass';
import { proposePush, resumePush } from './push';
import { gatedChanges } from './testGate';
import { codingAgentTools } from './tools';
import { loopBack, stageRunsOf } from './runState';
import { addCost, beginStageRun, endStageRun } from './stageRuns';
import type { Outcome, PipelineEngineDeps, StageCtx } from './types';

const TEST_TIMEOUT_MS = 15 * 60_000;
const SETUP_TIMEOUT_MS = 20 * 60_000;
const MAX_REPORT_DIFF = 60_000;

/**
 * Apply: a coding agent fixes the pending findings in a worktree of the PR branch; the change is
 * committed only when it leaves unrelated tests alone and the repository's tests pass (the test
 * gate), and the commit then waits for its push.
 *
 * The repository's commands run in the sandbox (worktreeAgent.runCommand): setup first, with the
 * network, on the branch as pushed; lint and tests after the agent, with none. A repository with
 * commands is not fixed while `code.run` is at Observe: the fix would be committed untested.
 */
export async function applyStage(deps: PipelineEngineDeps, c: StageCtx): Promise<Outcome> {
  const { repos, worktree } = deps;
  const { run, pr, stage, index } = c;
  const waiting = stageRunsOf(deps, run, index).find((s) => s.status === 'waiting');
  if (waiting) return resumePush(deps, c, waiting);
  const findings = run.state.pending;
  if (!findings.length) {
    const sr = repos.stageRuns.create({ runId: run.id, stageIndex: index, stageKind: 'apply', pass: 1, cycle: run.cycle });
    repos.stageRuns.update(sr.id, { status: 'skipped', summary: 'Nothing to fix', finishedAt: Date.now() });
    return { type: 'next', state: { skipped: [] } };
  }
  if (!pr.headRef) throw new Error('PR branch unknown; refresh and try again');
  const choice = chooseFor(deps, run, { providerId: stage.providerId, accountId: stage.accountId, modelId: stage.modelId }, true);
  const account = choice?.accountId ? repos.accounts.get(choice.accountId) : null;
  if (!choice || !account)
    return { type: 'pause', reason: 'Apply needs a Claude Code or Codex subscription account (Settings › Accounts), or the stage’s account is not one.' };
  const codeRepo = repos.codeRepos.bySlug(pr.repo);
  if ((codeRepo?.setupCommand || codeRepo?.testCommand || codeRepo?.lintCommand) && !worktree.canRunCode())
    return { type: 'pause', reason: `Apply runs this repository's setup, lint and test commands before it commits a fix, and ${CODE_RUN_OFF}` };
  const { sr, job } = beginStageRun(deps, c, { choice, queued: true, label: findings.some((f) => f.source === 'ci') ? 'Fix CI' : 'Apply fixes' });
  let wt: { repoPath: string; worktree: string; head: string } | null = null;
  let keep = false;
  try {
    await job.ready;
    wt = await worktree.branchWorktree({ repo: pr.repo, number: pr.number, headRef: pr.headRef }, `fix-${sr.id.slice(-6).toLowerCase()}`, (t) =>
      job.progress(t),
    );
    repos.stageRuns.update(sr.id, { repoPath: wt.repoPath, worktreePath: wt.worktree });
    job.log(`Worktree: ${wt.worktree} at origin/${pr.headRef} (${wt.head.slice(0, 12)})`);
    if (codeRepo?.setupCommand) {
      job.progress(`Setup: ${codeRepo.setupCommand}`);
      // Setup downloads dependencies, so it alone has the network; nothing has changed the branch yet.
      const s = await worktree.runCommand(wt.worktree, codeRepo.setupCommand, { timeoutMs: SETUP_TIMEOUT_MS, signal: job.signal, network: true });
      job.check();
      if (s.code !== 0) throw new Error(`The setup command failed (exit ${s.code}): ${s.output.slice(-1500)}`);
    }
    const persona = personaText(deps, stage.personaId, null);
    const context = run.state.skipped.length
      ? run.state.skipped.map((s) => `- ${s.id}: ${s.body.split('\n')[0]}\n  ${s.reason.split('\n').join('\n  ')}`).join('\n')
      : null;
    const commands = { testCommand: codeRepo?.testCommand ?? null, lintCommand: codeRepo?.lintCommand ?? null };
    const prompt = buildApplyPrompt({ pr, findings, ...commands, context, via: agentVia(account) });
    const r = await worktree.run(
      account,
      {
        cwd: wt.worktree,
        prompt,
        model: choice.modelId,
        system: `${persona.text ? `${persona.text}\n\n` : ''}${APPLY_SYSTEM}`,
        tools: EDIT_TOOLS,
        repoTools: { names: codingAgentTools(commands), base: null, ...commands },
        effort: effortArg(readGitHubSettings(repos).reviewEffort),
        writable: true,
        timeoutMs: AGENT_TIMEOUT_MS,
        label: 'fix agent',
        progress: 'Agent fixing',
      },
      job,
    );
    addCost(deps, sr, r.costUsd);
    if (!r.ok) throw new Error(r.error);
    repos.stageRuns.update(sr.id, { modelId: r.servedModel ?? choice.modelId });
    const parsed = parseApply(r.text, findings);
    if (parsed.parseError) job.log(parsed.parseError, 'warn');
    const byId = new Map(findings.map((f) => [f.id, f]));
    const skipped = parsed.skipped.map((s) => ({ id: s.id, body: byId.get(s.id)?.body ?? '', reason: s.reason }));
    const changed = await worktree.changedFiles(wt.worktree);
    job.log(changed.length ? `Changed: ${changed.join(', ')}` : 'The agent changed nothing', changed.length ? 'info' : 'warn');
    const report = (extra: string) =>
      repos.brainNotes.create({
        kind: 'apply_report',
        title: `Pipeline fixes: ${pr.repo}#${pr.number}`,
        body: `${parsed.doc}\n\n## Findings\n${findingsTable(findings.map((f) => ({ ...f, reason: parsed.fixed.includes(f.id) ? 'fixed' : (skipped.find((s) => s.id === f.id)?.reason ?? null) })))}${extra}`,
        sourceRef: pr.url,
      });
    if (!changed.length) {
      const note = report('');
      endStageRun(deps, sr, job, { status: 'done', noteId: note.id, summary: 'No changes made' });
      return {
        type: 'next',
        state: { pending: repos.pipelineRuns.get(run.id)!.state.pending.filter((f) => !findings.some((x) => x.id === f.id)), skipped, applied: [] },
      };
    }
    // The test gate can't be passed by rewriting tests or what the test command runs: those files stay as
    // they were unless a finding is about them.
    const touchedTests = gatedChanges(
      changed,
      findings.flatMap((x) => (x.path ? [x.path] : [])),
    );
    if (touchedTests.length) {
      const note = report(`\n\nNot committed: the fix changed tests no finding asked to change (${touchedTests.join(', ')}).`);
      endStageRun(
        deps,
        sr,
        job,
        { status: 'failed', noteId: note.id, summary: 'Changed tests no finding asked for; not committed', errorText: 'The fix changed unrelated tests' },
        'The fix changed unrelated tests',
      );
      return loopBack(deps, run, 'the fix changed tests no finding asked for', index, findings, {
        skipped: [
          ...skipped,
          {
            id: 'tests',
            body: `The previous attempt edited ${touchedTests.join(', ')}`,
            reason: 'Do not change tests, or the files that decide what the tests run; fix the code, or skip the finding and say why.',
          },
        ],
      });
    }
    let checks = '';
    if (codeRepo?.lintCommand) {
      job.progress(`Lint: ${codeRepo.lintCommand}`);
      const l = await worktree.runCommand(wt.worktree, codeRepo.lintCommand, { timeoutMs: TEST_TIMEOUT_MS, signal: job.signal });
      job.log(`Lint exit ${l.code}`, l.code ? 'warn' : 'info');
      checks += `\n\n## Lint (\`${codeRepo.lintCommand}\`): exit ${l.code}\n\`\`\`\n${l.output.slice(-4000)}\n\`\`\``;
    }
    if (codeRepo?.testCommand) {
      job.progress(`Tests: ${codeRepo.testCommand}`);
      const t = await worktree.runCommand(wt.worktree, codeRepo.testCommand, { timeoutMs: TEST_TIMEOUT_MS, signal: job.signal });
      job.check();
      job.log(`Tests exit ${t.code}${t.timedOut ? ' (timed out)' : ''}`, t.code ? 'error' : 'info');
      checks += `\n\n## Tests (\`${codeRepo.testCommand}\`): ${t.code ? `failed (exit ${t.code})` : 'passed'}\n\`\`\`\n${t.output.slice(-6000)}\n\`\`\``;
      if (t.code !== 0) {
        const note = report(`${checks}\n\nNot committed: the tests fail after the fix.`);
        endStageRun(
          deps,
          sr,
          job,
          { status: 'failed', noteId: note.id, summary: 'Tests fail after the fix; not committed', errorText: 'Tests fail after the fix' },
          'Tests fail after the fix',
        );
        return loopBack(deps, run, 'the tests still fail after the fix', index, findings, {
          skipped: [...skipped, { id: 'tests', body: `The previous attempt's change made \`${codeRepo.testCommand}\` fail`, reason: t.output.slice(-3000) }],
        });
      }
    } else checks += '\n\nNo test command is configured for this repository (Settings › Repos), so nothing was run before committing.';
    const fixed = findings.filter((f) => parsed.fixed.includes(f.id));
    const sha = await worktree.commitAll(wt.worktree, [
      `Fix ${fixed.length ? fixed.map((f) => f.id).join(', ') : 'review findings'}${findings.some((f) => f.source === 'ci') ? ' (CI)' : ''}`,
      (fixed.length ? fixed : findings).map((f) => `- ${f.id}: ${f.body.split('\n')[0]!.slice(0, 120)}`).join('\n'),
      `Prepared by Brian's PR pipeline (${choice.modelId ?? account.label}).`,
    ]);
    const stat = sha ? await worktree.showHead(wt.worktree, 'stat') : '';
    const patch = sha ? await worktree.showHead(wt.worktree, 'patch', MAX_REPORT_DIFF) : '';
    const note = report(`${checks}\n\n## Commit ${sha?.slice(0, 12) ?? ''} (not pushed yet)\n\`\`\`\n${stat}\n\`\`\`\n\n\`\`\`diff\n${patch}\n\`\`\``);
    const summary = `${fixed.length} fixed, ${skipped.length} skipped; commit ${sha?.slice(0, 7)} waiting to be pushed`;
    repos.stageRuns.update(sr.id, { headSha: sha, noteId: note.id, summary });
    job.log(summary);
    keep = true;
    endStageRun(deps, sr, job, { status: 'waiting' });
    const applied = [...run.state.applied, ...fixed.filter((f) => f.source !== 'ci')];
    // Comments queued while the agent worked stay pending for the next cycle.
    const pending = repos.pipelineRuns.get(run.id)!.state.pending.filter((f) => !findings.some((x) => x.id === f.id));
    const outcome = await proposePush(deps, c, repos.stageRuns.get(sr.id)!);
    return { ...outcome, state: { ...('state' in outcome ? outcome.state : {}), pending, skipped, applied } } as Outcome;
  } catch (e) {
    if (repos.stageRuns.get(sr.id)?.status === 'running') {
      endStageRun(
        deps,
        sr,
        job,
        { status: e instanceof JobCancelled ? 'stopped' : 'failed', errorText: e instanceof Error ? e.message : String(e) },
        e instanceof JobCancelled ? null : e instanceof Error ? e.message : String(e),
      );
    }
    throw e;
  } finally {
    if (!keep && wt) {
      await worktree.remove(wt.repoPath, wt.worktree).catch(() => {});
      if (repos.stageRuns.get(sr.id)?.worktreePath) repos.stageRuns.update(sr.id, { worktreePath: null });
    }
  }
}
