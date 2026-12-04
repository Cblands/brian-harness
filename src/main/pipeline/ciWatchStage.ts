import type { Finding } from '@shared/pipelines';
import { JobCancelled } from '../jobs/jobs';
import { sleep } from './helpers';
import { applyIndex, loopBack } from './runState';
import { beginStageRun, endStageRun } from './stageRuns';
import type { Outcome, PipelineEngineDeps, StageCtx } from './types';

/** CI watch: waits for the checks on the pushed head; failing checks become a CI finding for another fix cycle. */
export async function ciWatchStage(deps: PipelineEngineDeps, c: StageCtx): Promise<Outcome> {
  const { repos, gh } = deps;
  const { run, pr, stage, index } = c;
  const { sr, job } = beginStageRun(deps, c, { queued: false });
  const minutes = stage.params.timeoutMinutes ?? 60;
  const deadline = Date.now() + minutes * 60_000;
  const expected = run.state.pushedSha;
  const pollMs = deps.ciPollMs ?? 30_000;
  try {
    await job.ready;
    // GitHub can lag behind a push; after a few minutes, someone else's newer push wins.
    const shaDeadline = Date.now() + 5 * 60_000;
    let checks = await gh.prChecks(pr.url);
    for (;;) {
      job.check();
      if (expected && checks.headSha && checks.headSha !== expected && Date.now() < shaDeadline)
        job.progress(`Waiting for GitHub to see ${expected.slice(0, 7)} (it shows ${checks.headSha.slice(0, 7)})`);
      else if (checks.state === 'pending') job.progress('Waiting for the checks to finish');
      else break;
      if (Date.now() > deadline) {
        endStageRun(
          deps,
          sr,
          job,
          { status: 'failed', summary: `Checks did not finish within ${minutes} minutes`, errorText: 'Timed out' },
          `Checks did not finish within ${minutes} minutes`,
        );
        return { type: 'pause', reason: `CI did not finish within ${minutes} minutes. Resume waits again.` };
      }
      await sleep(pollMs, job.signal);
      job.check();
      checks = await gh.prChecks(pr.url);
    }
    if (checks.state !== 'fail') {
      endStageRun(deps, sr, job, {
        status: 'done',
        summary: checks.state === 'none' ? 'No checks on this PR' : `Checks passed on ${checks.headSha?.slice(0, 7) ?? 'the head'}`,
      });
      return { type: 'next', state: { pushedSha: null } };
    }
    const names = checks.failing.map((f) => f.name);
    job.log(`Failing: ${names.join(', ')}`, 'warn');
    const runIds = [...new Set(checks.failing.map((f) => f.runId).filter((x): x is string => !!x))].slice(0, 3);
    const logs: string[] = [];
    for (const id of runIds) {
      job.progress(`Fetching the failed log of run ${id}`);
      logs.push(
        `### Run ${id}\n${await gh.failedRunLog(pr.repo, id).catch((e: unknown) => `(log unavailable: ${e instanceof Error ? e.message : String(e)})`)}`,
      );
    }
    const note = repos.brainNotes.create({
      kind: 'ci_failure',
      title: `CI failed: ${pr.repo}#${pr.number}`,
      body: `Failing checks on ${checks.headSha?.slice(0, 12) ?? 'the head'}: ${checks.failing.map((f) => (f.url ? `[${f.name}](${f.url})` : f.name)).join(', ')}\n\n${logs.map((l) => `\`\`\`\n${l.slice(-12_000)}\n\`\`\``).join('\n\n')}`,
      sourceRef: pr.url,
    });
    endStageRun(deps, sr, job, {
      status: 'done',
      noteId: note.id,
      summary: `${names.length} failing check${names.length === 1 ? '' : 's'}: ${names.join(', ').slice(0, 200)}`,
    });
    const finding: Finding = {
      id: 'CI',
      severity: 'blocker',
      path: null,
      line: null,
      body: `CI fails on ${checks.headSha?.slice(0, 12) ?? 'the PR head'}: ${names.join(', ')}.\n\nFailed logs:\n${logs.join('\n\n').slice(-30_000) || '(no Actions logs available)'}`,
      verdict: 'confirmed',
      reason: null,
      proposedFix: null,
      isNew: false,
      source: 'ci',
    };
    return loopBack(
      deps,
      run,
      'CI failed',
      applyIndex(run, index),
      [...repos.pipelineRuns.get(run.id)!.state.pending.filter((f) => f.source !== 'ci'), finding],
      { pushedSha: null },
    );
  } catch (e) {
    if (repos.stageRuns.get(sr.id)?.status === 'running')
      endStageRun(
        deps,
        sr,
        job,
        { status: e instanceof JobCancelled ? 'stopped' : 'failed', errorText: e instanceof Error ? e.message : String(e) },
        e instanceof JobCancelled ? null : e instanceof Error ? e.message : String(e),
      );
    throw e;
  }
}
