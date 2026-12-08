import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { STAGE_WRITES, defaultStages, effectiveStageLevel, stageCap, type PipelineStage } from '@shared/pipelines';
import type { BrianEvent } from '@shared/agents';
import type { Account, PrRow, ReviewThread, StreamEvent } from '@shared/types';
import { Proposals } from '../src/main/autonomy/proposals';
import { registerGitHubExecutors } from '../src/main/github/actions';
import { WorktreeAgent } from '../src/main/code/worktreeAgent';
import type { Repos } from '../src/main/db/repos/index';
import { checksOf, GhClient } from '../src/main/github/client';
import { Jobs } from '../src/main/jobs/jobs';
import { PipelineEngine } from '../src/main/pipeline/engine';
import { overBudget } from '../src/main/pipeline/budget';
import { chooseModel } from '../src/main/pipeline/choose';
import { parseApply, parseValidation } from '../src/main/pipeline/findings';
import { eventCount, prRow, testDb } from './helpers/db';
import { testOrchestrator } from './helpers/orchestrator';
import { yes } from './helpers/confirm';
import { recordingAgentTools } from './helpers/agentTools';

const tmp = mkdtempSync(join(tmpdir(), 'brian-pipe-'));
/** The head commit of the test PR as Brian last saw it. */
const PR_HEAD = 'a1'.repeat(20);
afterAll(() => execFileSync('rm', ['-rf', tmp]));

const sh = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', '-c', 'init.defaultBranch=main', ...args], { cwd, encoding: 'utf8' });

const IMPOSSIBLE = '[ "$(add 2 3)" = 5 ] && [ "$(add 2 3)" = 6 ] || { echo "contradiction"; exit 1; }\n';

/** Origin with main, and a feature branch (my PR) whose `add` subtracts; test.sh checks it. */
function makeOrigin(name: string, test = '[ "$(add 2 3)" = 5 ] || { echo "add 2 3 is $(add 2 3)"; exit 1; }\n') {
  const root = join(tmp, name);
  const origin = join(root, 'origin.git');
  const seed = join(root, 'seed');
  execFileSync('mkdir', ['-p', origin, seed]);
  sh(origin, 'init', '--bare', '-q');
  sh(seed, 'init', '-q');
  writeFileSync(join(seed, 'calc.sh'), 'add() { echo $(( $1 + $2 )); }\n');
  writeFileSync(join(seed, 'test.sh'), `. ./calc.sh\n${test}`);
  sh(seed, 'add', '.');
  sh(seed, 'commit', '-qm', 'base');
  sh(seed, 'checkout', '-qb', 'feature');
  writeFileSync(join(seed, 'calc.sh'), 'add() { echo $(( $1 - $2 )); }\n# speed it up\n');
  sh(seed, 'commit', '-qam', 'feature');
  sh(seed, 'remote', 'add', 'origin', origin);
  sh(seed, 'push', '-q', 'origin', 'main', 'feature');
  const checkout = join(root, 'checkout');
  sh(root, 'clone', '-q', origin, checkout);
  const diff = sh(seed, 'diff', 'main', 'feature');
  return { origin, checkout, diff };
}

const reviewText = [
  '## Summary\nChanges add. Risk **high**.',
  '## Findings\n- **blocker** `calc.sh:1`: add subtracts.\n- **nit** `calc.sh:2`: comment is vague.',
  '## Verdict\n**request changes**',
  '```brian-review',
  JSON.stringify({
    event: 'REQUEST_CHANGES',
    body: 'add is broken',
    comments: [
      { path: 'calc.sh', line: 1, side: 'RIGHT', kind: 'finding', severity: 'blocker', body: 'add subtracts instead of adding' },
      { path: 'calc.sh', line: 2, side: 'RIGHT', kind: 'finding', severity: 'nit', body: 'vague comment' },
    ],
  }),
  '```',
].join('\n');

/** Stands in for Claude Code: answers as reviewer, validator or fixer from the prompt. */
class FakeClaude {
  calls: { role: string; cwd: string; prompt: string; tools: string[]; settingsAllow?: string[]; brianTools: string[]; model: string | null }[] = [];
  /** 'fix' replaces - with +; 'noop' changes nothing; 'hang' waits for abort. */
  applyMode: 'fix' | 'noop' | 'hang' | 'cheat' = 'fix';
  reviewMode: 'normal' | 'hang' = 'normal';
  async *agent(
    _a: Account,
    opts: {
      cwd: string;
      prompt: string;
      appendSystem: string;
      tools: string[];
      settingsAllow?: string[];
      mcp?: { tools: string[] } | null;
      model: string | null;
    },
    signal: AbortSignal,
  ): AsyncIterable<StreamEvent> {
    const role = opts.appendSystem.includes('fixing confirmed review findings') ? 'apply' : opts.prompt.includes('brian-validation') ? 'validator' : 'reviewer';
    this.calls.push({
      role,
      cwd: opts.cwd,
      prompt: opts.prompt,
      tools: opts.tools,
      settingsAllow: opts.settingsAllow,
      brianTools: opts.mcp?.tools ?? [],
      model: opts.model,
    });
    const hang = (role === 'apply' && this.applyMode === 'hang') || (role === 'reviewer' && this.reviewMode === 'hang');
    if (hang) {
      await new Promise<void>((r) => (signal.aborted ? r() : signal.addEventListener('abort', () => r())));
      yield { type: 'error', kind: 'aborted', message: 'Aborted' };
      return;
    }
    yield { type: 'tool_use', id: 't', name: 'Read', input: { file_path: join(opts.cwd, 'calc.sh') } };
    let text: string;
    if (role === 'reviewer') text = reviewText;
    else if (role === 'validator') {
      const final = opts.prompt.includes('changed my pull request to fix');
      const src = await readFile(join(opts.cwd, 'calc.sh'), 'utf8');
      const fixed = src.includes('$1 + $2');
      const verdicts = final
        ? [{ id: 'F1', verdict: fixed ? 'dismissed' : 'confirmed', reason: fixed ? 'Fixed.' : 'Still subtracts.' }]
        : [
            { id: 'F1', verdict: 'confirmed', reason: 'test.sh fails', fix: 'Use +' },
            { id: 'F2', verdict: 'dismissed', reason: 'Style only' },
          ];
      text = `F1 checked.\n\`\`\`brian-validation\n${JSON.stringify({ verdicts, new: [] })}\n\`\`\``;
    } else {
      if (this.applyMode === 'fix' || this.applyMode === 'cheat') {
        const p = join(opts.cwd, 'calc.sh');
        await writeFile(p, (await readFile(p, 'utf8')).replace('$1 - $2', '$1 + $2'));
      }
      // Makes the tests pass by rewriting them.
      if (this.applyMode === 'cheat') await writeFile(join(opts.cwd, 'test.sh'), 'exit 0\n');
      text = `**Summary** fixed add.\n\`\`\`brian-apply\n${JSON.stringify({ fixed: this.applyMode === 'noop' ? [] : ['F1'], skipped: [] })}\n\`\`\``;
    }
    yield { type: 'text_delta', text };
    yield { type: 'usage', usage: { input: 100, output: 10, cacheRead: 0, cacheWrite: 0, reportedCostUsd: 0.01 } };
    yield { type: 'done', servedModel: 'claude-sonnet-5' };
  }
}

class FakeGh extends GhClient {
  checksState: 'pass' | 'fail' = 'pass';
  checkCalls = 0;
  constructor(
    private readonly origin: string,
    private readonly diff: string,
  ) {
    super(async () => '');
  }
  override async prDetails() {
    return {
      title: 'Faster add',
      body: '',
      author: 'me',
      baseRefName: 'main',
      headRefName: 'feature',
      headRefOid: sh(this.origin, 'rev-parse', 'feature').trim(),
      files: [{ path: 'calc.sh', additions: 2, deletions: 1 }],
      commits: [{ messageHeadline: 'feature' }],
    };
  }
  override async prDiff() {
    return this.diff;
  }
  override async prChecks() {
    this.checkCalls++;
    const head = sh(this.origin, 'rev-parse', 'feature').trim();
    return this.checksState === 'pass'
      ? checksOf(head, [{ __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS' }])
      : checksOf(head, [
          { __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'FAILURE', detailsUrl: 'https://github.com/o/r/actions/runs/77/job/1' },
        ]);
  }
  override async failedRunLog(_repo: string, id: string) {
    return `run ${id}: test.sh failed`;
  }
  threads: ReviewThread[] = [];
  override async unresolvedThreads() {
    return this.threads;
  }
}

function stages(over: Partial<PipelineStage> = {}): PipelineStage[] {
  return defaultStages().map((s) => ({ ...s, pause: false, ...over }));
}

function setup(name: string, opts: { test?: string; maxFixCycles?: number; stages?: PipelineStage[]; mergeable?: boolean; codeRun?: boolean } = {}) {
  const { origin, checkout, diff } = makeOrigin(name, opts.test);
  const { db, repos, tracker } = testDb();
  // Running the repository's commands is a switch of its own, off until raised.
  if (opts.codeRun !== false) repos.autonomy.set('code.run', 'act_with_approval');
  repos.codeRepos.create({ slug: 'o/r', localPath: checkout, testCommand: 'sh test.sh' });
  const acct = repos.accounts.create({ provider: 'anthropic', kind: 'cli', label: 'Max', config: { configDir: null } });
  const base = {
    repo: 'o/r',
    title: 'Faster add',
    url: 'https://github.com/o/r/pull/7',
    authorLogin: 'me',
    additions: 2,
    headRef: 'feature',
    headSha: PR_HEAD,
    mergeState: 'BLOCKED',
    nodeId: 'PR_7',
  };
  repos.prs.upsert(prRow({ ...base, number: 7, isMine: true }), Date.now());
  repos.prs.upsert(prRow({ ...base, number: 8, isMine: false, authorLogin: 'bob' }), Date.now());
  repos.prs.setNodeAndMergeable('o/r#7', 'PR_7', 'MERGEABLE');
  const p = repos.pipelines.getDefault();
  repos.pipelines.update(p.id, { stages: opts.stages ?? stages(), maxFixCycles: opts.maxFixCycles ?? 2 });
  const claude = new FakeClaude();
  const gh = new FakeGh(origin, diff);
  const userDataDir = join(tmp, `ud-${name}`);
  const shellPath = async () => process.env.PATH ?? '';
  const orchestrator = testOrchestrator({ repos, tracker });
  const agentTools = recordingAgentTools();
  const worktree = new WorktreeAgent({
    repos,
    gh,
    userDataDir,
    shellPath,
    claude,
    agentTools: agentTools.open,
    recordUsage: (_a, _m, _s, u) => u.reportedCostUsd ?? 0,
  });
  const jobs = new Jobs(repos, () => {});
  const ref: { engine: PipelineEngine | null } = { engine: null };
  const proposals = new Proposals({ confirm: yes, repos, jobs, tracker, onChanged: () => {}, onDecided: (x) => ref.engine?.onProposalDecided(x) });
  const unused = new Proxy(
    {},
    {
      get: () => () => {
        throw new Error('not wired');
      },
    },
  );
  const merged: string[] = [];
  const mergedAt: string[] = [];
  const prActions = {
    ownPr: (id: string) => {
      if (!opts.mergeable) throw new Error('Not mergeable right now (blocked)');
      return repos.prs.get(id)!;
    },
    headToMerge: (pr: PrRow) => pr.headSha!,
    merge: async (id: string, head: string) => {
      merged.push(id);
      mergedAt.push(head);
      repos.prs.markClosed(id, 'merged', Date.now());
      return { url: null };
    },
  };
  registerGitHubExecutors(proposals, {
    repos,
    reviewer: unused as never,
    commentReviewer: unused as never,
    conflictResolver: unused as never,
    prActions: prActions as never,
    pipeline: { push: (id, sha, ctx) => ref.engine!.push(id, sha, ctx), prIdOfStageRun: (id) => ref.engine?.prIdOfStageRun(id) ?? null },
  });
  // Comment reviews are not wired. What a test may ask is whether one was started.
  const commentStarts: string[] = [];
  const commentReviewer = {
    start: (prId: string) => {
      commentStarts.push(prId);
      throw new Error('not wired');
    },
  };
  const listeners: ((e: BrianEvent) => void)[] = [];
  const bus = {
    on: (fn: (e: BrianEvent) => void) => {
      listeners.push(fn);
      return () => {};
    },
  };
  const newComment = () =>
    listeners.forEach((fn) => fn({ name: 'pr.new_comment', at: Date.now(), key: `c${Date.now()}`, title: 'A comment', payload: { prId: 'o/r#7' } }));
  const make = () =>
    new PipelineEngine({
      repos,
      gh,
      orchestrator,
      worktree,
      commentReviewer: commentReviewer as never,
      bus,
      prActions,
      proposals,
      jobs,
      notifier: { notify: () => true },
      tracker,
      userDataDir,
      shellPath,
      onChanged: () => {},
      ciPollMs: 10,
    });
  ref.engine = make();
  return {
    db,
    repos,
    origin,
    checkout,
    claude,
    gh,
    agentTools,
    proposals,
    jobs,
    acct,
    ref,
    make,
    merged,
    mergedAt,
    commentStarts,
    newComment,
    events: (k: string) => eventCount(db, k),
  };
}

const status = (repos: Repos, id: string) => repos.pipelineRuns.get(id)!.status;
const poll = (fn: () => unknown, value: unknown) => expect.poll(fn, { timeout: 20_000, interval: 20 }).toBe(value);

describe('PipelineEngine', { timeout: 30_000 }, () => {
  it('reviews, validates, fixes with passing tests, waits for the push, watches CI, validates again and stops at the gate', async () => {
    const s = setup('happy');
    const { repos, origin } = s;
    repos.autonomy.set('github.push', 'act_with_approval');
    const before = sh(origin, 'rev-parse', 'feature').trim();
    const run = s.ref.engine!.startRun('o/r#7', null);
    await poll(() => status(repos, run.id), 'waiting_approval');
    let r = repos.pipelineRuns.get(run.id)!;
    expect(r).toMatchObject({ currentStage: 1, waitReason: 'Approve the push in the Inbox', state: { waitingOn: 'proposal' } });
    const srs = repos.stageRuns.forRun(run.id);
    expect(srs.map((x) => [x.stageKind, x.pass, x.status])).toEqual([
      ['review', 1, 'done'],
      ['review', 2, 'done'],
      ['apply', 1, 'waiting'],
    ]);
    // Pass 2 validated: F1 confirmed, F2 dismissed; the validator used a different model (diversity).
    expect(srs[1]!.findings!.map((f) => [f.id, f.verdict])).toEqual([
      ['F1', 'confirmed'],
      ['F2', 'dismissed'],
    ]);
    expect(srs[1]!.choice).toMatch(/diversity/);
    // No agent has a shell. A pass reads files, and gets git and the tests as Brian's tools; the fix agent
    // edits files, and gets its own changes, the history and the tests the same way.
    const validator = s.claude.calls.find((c) => c.role === 'validator')!;
    expect(validator.tools).toEqual(['Read', 'Glob', 'Grep']);
    expect(validator.settingsAllow).toEqual([`Read(/${validator.cwd}/**)`]);
    expect(validator.brianTools).toEqual(['repo_diff', 'repo_log', 'repo_show', 'repo_blame', 'run_tests']);
    expect(validator.prompt).toContain("You may run the repository's tests with the `run_tests` tool");
    expect(validator.prompt).toContain('There is no shell.');
    const fixer = s.claude.calls.find((c) => c.role === 'apply')!;
    expect(fixer.tools).toEqual(['Read', 'Edit', 'Write', 'Glob', 'Grep']);
    expect(fixer.brianTools).toEqual(['repo_log', 'repo_show', 'repo_blame', 'repo_changes', 'run_tests']);
    expect(fixer.prompt).toContain('Run the tests with the `run_tests` tool. They run with no network.');
    expect(s.agentTools.sessions.every((x) => !x.open)).toBe(true);
    expect(s.agentTools.sessions.at(-1)!.checkout).toEqual({ cwd: fixer.cwd, base: null, testCommand: 'sh test.sh', lintCommand: null });
    expect(repos.brainNotes.get(srs[0]!.noteId!)!.kind).toBe('review');
    expect(repos.brainNotes.get(srs[1]!.noteId!)!.kind).toBe('validation');
    const report = repos.brainNotes.get(srs[2]!.noteId!)!;
    expect(report.kind).toBe('apply_report');
    expect(report.body).toContain('## Tests (`sh test.sh`): passed');
    // Committed locally, nothing pushed yet.
    expect(sh(origin, 'rev-parse', 'feature').trim()).toBe(before);
    expect(existsSync(srs[2]!.worktreePath!)).toBe(true);
    expect(r.state.pending).toEqual([]);
    expect(r.state.applied.map((f) => f.id)).toEqual(['F1']);

    const proposal = repos.proposals.get(srs[2]!.proposalId!)!;
    expect(proposal).toMatchObject({ taskKind: 'github.push', status: 'proposed', actor: 'agent', sourceKind: 'pipeline' });
    // The proposal names the prepared commit; a push for any other commit is refused.
    expect(proposal.action).toEqual({ stageRunId: srs[2]!.id, sha: srs[2]!.headSha });
    expect(proposal.previewMd).toContain(srs[2]!.headSha!.slice(0, 12));
    await expect(s.ref.engine!.push(srs[2]!.id, 'f'.repeat(40), {} as never)).rejects.toThrow(/no longer ffffffffffff, the one this push was proposed for/);
    expect(sh(origin, 'rev-parse', 'feature').trim()).toBe(before);
    await s.proposals.approve(proposal.id);
    expect(sh(origin, 'show', 'feature:calc.sh')).toContain('$1 + $2');
    expect(sh(origin, 'merge-base', '--is-ancestor', before, 'feature')).toBe('');
    // CI passes, no threads, the final validator dismisses F1 (fixed): the gate waits.
    await poll(() => repos.pipelineRuns.get(run.id)!.state.waitingOn, 'gate');
    r = repos.pipelineRuns.get(run.id)!;
    expect(r).toMatchObject({ status: 'waiting_approval', currentStage: 5, waitReason: 'Ready to merge?', cycle: 0 });
    const all = repos.stageRuns.forRun(run.id);
    expect(all.map((x) => [x.stageKind, x.status])).toEqual([
      ['review', 'done'],
      ['review', 'done'],
      ['apply', 'done'],
      ['ci_watch', 'done'],
      ['comments', 'skipped'],
      ['review', 'done'],
      ['gate', 'waiting'],
    ]);
    expect(all[5]!.findings!.map((f) => [f.id, f.verdict])).toEqual([['F1', 'dismissed']]);
    expect(r.costUsd).toBeCloseTo(0.04);
    expect(repos.audit.recent(5)[0]).toMatchObject({ taskKind: 'github.push', result: 'ok', proposalId: proposal.id });

    s.ref.engine!.approve(run.id);
    await poll(() => status(repos, run.id), 'done');
    expect(s.events('finding_confirmed')).toBe(1);
    expect(s.events('finding_dismissed')).toBe(2);
    expect(s.events('pipeline_converged')).toBe(1);
    expect(s.events('pipeline_stage')).toBe(6); // the skipped comments stage ran no job
    expect(s.events('fix_cycle')).toBe(0);
  });

  it('while code.run is at Observe a pass is not offered the tests, and Apply pauses before anything runs or changes', async () => {
    const s = setup('switched-off', { codeRun: false });
    const { repos, origin } = s;
    const before = sh(origin, 'rev-parse', 'feature').trim();
    const run = s.ref.engine!.startRun('o/r#7', null);
    await poll(() => status(repos, run.id), 'paused');
    expect(repos.pipelineRuns.get(run.id)).toMatchObject({ currentStage: 1 });
    expect(repos.pipelineRuns.get(run.id)!.waitReason).toMatch(
      /^Apply runs this repository's setup, lint and test commands before it commits a fix, and code\.run is set to Observe/,
    );
    const validator = s.claude.calls.find((c) => c.role === 'validator')!;
    expect(validator.brianTools).toEqual(['repo_diff', 'repo_log', 'repo_show', 'repo_blame']);
    expect(validator.prompt).toContain('No tests can be run here');
    expect(s.claude.calls.some((c) => c.role === 'apply')).toBe(false);
    expect(repos.stageRuns.forRun(run.id).map((x) => x.stageKind)).toEqual(['review', 'review']);
    expect(sh(origin, 'rev-parse', 'feature').trim()).toBe(before);
    // Raised, a Resume carries on from the same stage.
    repos.autonomy.set('code.run', 'propose');
    repos.autonomy.set('github.push', 'act_with_approval');
    s.ref.engine!.resume(run.id);
    await poll(() => status(repos, run.id), 'waiting_approval');
    expect(repos.stageRuns.forRun(run.id).at(-1)).toMatchObject({ stageKind: 'apply', status: 'waiting' });
  });

  it('pauses with the non-convergence message when the fix cannot pass the tests', async () => {
    const s = setup('impossible', { test: IMPOSSIBLE, maxFixCycles: 1 });
    const run = s.ref.engine!.startRun('o/r#7', null);
    await poll(() => status(s.repos, run.id), 'paused');
    const r = s.repos.pipelineRuns.get(run.id)!;
    expect(r.waitReason).toMatch(/^Needs a human: 1 cycle without convergence \(the tests still fail after the fix\)/);
    expect(r.state.pending.map((f) => f.id)).toEqual(['F1']);
    const apply = s.repos.stageRuns.forRun(run.id).find((x) => x.stageKind === 'apply')!;
    expect(apply).toMatchObject({ status: 'failed', errorText: 'Tests fail after the fix', worktreePath: null, headSha: null });
    expect(s.repos.brainNotes.get(apply.noteId!)!.body).toContain('contradiction');
    expect(s.events('pipeline_gave_up')).toBe(1);
    // Nothing was pushed or proposed.
    expect(s.repos.proposals.list()).toEqual([]);
  });

  it('never commits a fix that rewrites tests no finding is about', async () => {
    const s = setup('cheat', { test: IMPOSSIBLE, maxFixCycles: 1 });
    s.claude.applyMode = 'cheat';
    const run = s.ref.engine!.startRun('o/r#7', null);
    await poll(() => status(s.repos, run.id), 'paused');
    expect(s.repos.pipelineRuns.get(run.id)!.waitReason).toMatch(/Needs a human: 1 cycle without convergence \(the fix changed tests no finding asked for\)/);
    const apply = s.repos.stageRuns.forRun(run.id).find((x) => x.stageKind === 'apply')!;
    expect(apply).toMatchObject({ status: 'failed', headSha: null });
    expect(s.repos.brainNotes.get(apply.noteId!)!.body).toContain('Not committed: the fix changed tests no finding asked to change (test.sh)');
    expect(s.repos.proposals.list()).toEqual([]);
  });

  it('retries a failing fix once more with the test output before giving up (max 2)', async () => {
    const s = setup('retry', { test: IMPOSSIBLE, maxFixCycles: 2 });
    const run = s.ref.engine!.startRun('o/r#7', null);
    await poll(() => status(s.repos, run.id), 'paused');
    expect(s.repos.pipelineRuns.get(run.id)!.waitReason).toMatch(/Needs a human: 2 cycles without convergence/);
    expect(s.claude.calls.filter((c) => c.role === 'apply')).toHaveLength(2);
    expect(s.events('fix_cycle')).toBe(1);
  });

  it('refuses team PRs and a second run on the same PR', () => {
    const s = setup('refuse');
    expect(() => s.ref.engine!.startRun('o/r#8', null)).toThrow(/only on your own PRs/);
    s.claude.reviewMode = 'hang';
    const run = s.ref.engine!.startRun('o/r#7', null);
    expect(() => s.ref.engine!.startRun('o/r#7', null)).toThrow(/already running/);
    return s.ref.engine!.stop(run.id).then((r) => expect(r.status).toBe('stopped'));
  });

  it('waits for approval before paused stages, and resumes a run after a restart from the same stage', async () => {
    const s = setup('restart', { stages: defaultStages() });
    s.repos.autonomy.set('github.push', 'act_with_approval');
    const run = s.ref.engine!.startRun('o/r#7', null);
    await poll(() => s.repos.pipelineRuns.get(run.id)!.state.waitingOn, 'stage');
    expect(s.repos.pipelineRuns.get(run.id)).toMatchObject({
      status: 'waiting_approval',
      currentStage: 1,
      waitReason: 'Approve to start Apply fixes (stage 2 of 6)',
    });
    // Quit mid-stage: the fix agent hangs, then the app quits (shutdown, every job cancelled).
    s.claude.applyMode = 'hang';
    s.ref.engine!.approve(run.id);
    await poll(() => s.repos.stageRuns.forRun(run.id).some((x) => x.stageKind === 'apply' && x.status === 'running'), true);
    const interrupted = s.repos.stageRuns.forRun(run.id).find((x) => x.stageKind === 'apply')!;
    s.ref.engine!.shutdown();
    s.jobs.cancelAll();
    await poll(() => {
      const x = s.repos.stageRuns.get(interrupted.id)!;
      return x.status === 'stopped' && x.worktreePath === null;
    }, true);
    expect(s.repos.pipelineRuns.get(run.id)!.status).toBe('running');
    // A hard kill leaves a stage run "running" in the database; the next launch marks it failed.
    const killed = s.repos.stageRuns.create({ runId: run.id, stageIndex: 1, stageKind: 'apply', pass: 1, cycle: 0 });
    s.claude.applyMode = 'fix';
    s.ref.engine = s.make();
    await s.ref.engine.recover();
    expect(s.repos.stageRuns.get(killed.id)).toMatchObject({ status: 'failed', errorText: 'Interrupted (app quit)' });
    expect(s.repos.stageRuns.get(interrupted.id)).toMatchObject({ status: 'stopped', worktreePath: null });
    await poll(() => s.repos.pipelineRuns.get(run.id)!.state.waitingOn, 'proposal');
    expect(s.repos.pipelineRuns.get(run.id)!.currentStage).toBe(1);
    const applies = s.repos.stageRuns.forRun(run.id).filter((x) => x.stageKind === 'apply');
    expect(applies.map((x) => x.status)).toEqual(['stopped', 'failed', 'waiting']);
    // The review stage wasn't repeated.
    expect(s.claude.calls.filter((c) => c.role === 'reviewer')).toHaveLength(1);
  });

  it('pauses when github.push is at Observe and proposes again on Resume', async () => {
    const s = setup('observe');
    const run = s.ref.engine!.startRun('o/r#7', null);
    await poll(() => status(s.repos, run.id), 'paused');
    expect(s.repos.pipelineRuns.get(run.id)!.waitReason).toMatch(/^Not pushed: github.push is set to Observe/);
    const apply = s.repos.stageRuns.forRun(run.id).find((x) => x.stageKind === 'apply')!;
    expect(apply).toMatchObject({ status: 'waiting', proposalId: null });
    s.repos.autonomy.set('github.push', 'propose');
    s.ref.engine!.resume(run.id);
    await poll(() => s.repos.pipelineRuns.get(run.id)!.state.waitingOn, 'proposal');
    expect(s.repos.pipelineRuns.get(run.id)!.waitReason).toMatch(/github.push is at Propose/);
    // The same commit is proposed; the agent didn't run again.
    expect(s.claude.calls.filter((c) => c.role === 'apply')).toHaveLength(1);
    await s.ref.engine!.stop(run.id);
    expect(existsSync(apply.worktreePath!)).toBe(false);
    expect(s.repos.proposals.list({ status: 'rejected' })).toHaveLength(1);
  });

  it('Pause then Resume on a run that waits for your approval asks again: Resume is not the approval', async () => {
    const s = setup('pauseresume', { stages: defaultStages() });
    const run = s.ref.engine!.startRun('o/r#7', null);
    await poll(() => s.repos.pipelineRuns.get(run.id)!.state.waitingOn, 'stage');
    s.ref.engine!.pause(run.id);
    expect(status(s.repos, run.id)).toBe('paused');
    s.ref.engine!.resume(run.id);
    await poll(() => status(s.repos, run.id), 'waiting_approval');
    expect(s.repos.pipelineRuns.get(run.id)).toMatchObject({
      currentStage: 1,
      waitReason: 'Approve to start Apply fixes (stage 2 of 6)',
      state: { waitingOn: 'stage', approvedStage: null },
    });
    expect(s.repos.stageRuns.forRun(run.id).filter((x) => x.stageKind === 'apply')).toEqual([]);
    await s.ref.engine!.stop(run.id);

    // The same at a gate: it is still waiting, not approved.
    const g = setup('pausegate', { stages: [{ ...defaultStages()[5]! }] });
    const r2 = g.ref.engine!.startRun('o/r#7', null);
    await poll(() => g.repos.pipelineRuns.get(r2.id)!.state.waitingOn, 'gate');
    g.ref.engine!.pause(r2.id);
    g.ref.engine!.resume(r2.id);
    await poll(() => status(g.repos, r2.id), 'waiting_approval');
    expect(g.repos.pipelineRuns.get(r2.id)!.state.waitingOn).toBe('gate');
    expect(g.repos.stageRuns.forRun(r2.id).map((x) => [x.stageKind, x.status])).toEqual([['gate', 'waiting']]);
    await g.ref.engine!.stop(r2.id);
  });

  it('ends a run waiting at the gate when the PR is merged elsewhere, and pauses when its push proposal expires', async () => {
    const gateOnly = [{ ...defaultStages()[5]! }];
    const s = setup('sweep', { stages: gateOnly });
    const run = s.ref.engine!.startRun('o/r#7', null);
    await poll(() => s.repos.pipelineRuns.get(run.id)!.state.waitingOn, 'gate');
    // No stage pause before the gate: one approval, not two.
    expect(s.repos.stageRuns.forRun(run.id).map((x) => [x.stageKind, x.status])).toEqual([['gate', 'waiting']]);
    s.repos.prs.markClosed('o/r#7', 'merged', Date.now());
    await s.ref.engine!.sweepClosed();
    expect(s.repos.pipelineRuns.get(run.id)).toMatchObject({ status: 'done', summary: 'The PR was merged' });
    expect(s.repos.stageRuns.forRun(run.id)[0]!.status).toBe('stopped');

    const t = setup('expire');
    t.repos.autonomy.set('github.push', 'act_with_approval');
    const r2 = t.ref.engine!.startRun('o/r#7', null);
    await poll(() => t.repos.pipelineRuns.get(r2.id)!.state.waitingOn, 'proposal');
    const prop = t.repos.proposals.list({ status: 'proposed' })[0]!;
    t.db.prepare('UPDATE action_proposals SET expires_at = 1 WHERE id = ?').run(prop.id);
    t.proposals.expire();
    expect(t.repos.pipelineRuns.get(r2.id)).toMatchObject({ status: 'paused', waitReason: expect.stringMatching(/^The push was expired/) });
    t.ref.engine!.resume(r2.id);
    await poll(() => t.repos.proposals.list({ status: 'proposed' }).length, 1);
    expect(t.repos.proposals.list({ status: 'proposed' })[0]!.id).not.toBe(prop.id);
    await t.ref.engine!.stop(r2.id);
  });

  it('pauses at its budget, and goes on once the budget of its pipeline is raised', async () => {
    const s = setup('budget');
    const { repos } = s;
    repos.autonomy.set('github.push', 'act_with_approval');
    // Each model run of the stand-in costs one cent. The review stage's two passes spend the two cents.
    repos.pipelines.update(repos.pipelines.getDefault().id, { budgetUsd: 0.02 });
    const run = s.ref.engine!.startRun('o/r#7', null);
    await poll(() => status(repos, run.id), 'paused');
    expect(repos.pipelineRuns.get(run.id)).toMatchObject({
      currentStage: 1,
      waitReason: 'Budget reached: $0.02 of $0.02. Raise it in the pipeline, then Resume.',
    });
    expect(s.claude.calls.map((c) => c.role)).toEqual(['reviewer', 'validator']);
    // Resume alone changes nothing: the money is still spent.
    s.ref.engine!.resume(run.id);
    await poll(() => status(repos, run.id), 'paused');
    expect(s.claude.calls).toHaveLength(2);
    // The run took a copy of its pipeline when it started. The budget is read from the pipeline itself.
    repos.pipelines.update(repos.pipelines.getDefault().id, { budgetUsd: 1 });
    s.ref.engine!.resume(run.id);
    await poll(() => status(repos, run.id), 'waiting_approval');
    expect(s.claude.calls.map((c) => c.role)).toEqual(['reviewer', 'validator', 'apply']);
    // With the budget taken off the pipeline there is no limit.
    repos.pipelines.update(repos.pipelines.getDefault().id, { budgetUsd: 0.01 });
    expect(overBudget({ repos }, run.id)).toMatch(/^Budget reached: \$0\.03 of \$0\.01/);
    repos.pipelines.update(repos.pipelines.getDefault().id, { budgetUsd: null });
    expect(overBudget({ repos }, run.id)).toBeNull();
  });

  it('checks the budget before each pass of a review stage, and Resume continues with the pass it stopped before', async () => {
    const s = setup('budget-pass');
    const { repos } = s;
    repos.autonomy.set('github.push', 'act_with_approval');
    // One cent is spent by the reviewer pass. The validator pass of the same stage must not start.
    repos.pipelines.update(repos.pipelines.getDefault().id, { budgetUsd: 0.01 });
    const run = s.ref.engine!.startRun('o/r#7', null);
    await poll(() => status(repos, run.id), 'paused');
    expect(repos.pipelineRuns.get(run.id)).toMatchObject({
      currentStage: 0,
      costUsd: 0.01,
      waitReason: 'Budget reached: $0.01 of $0.01. Raise it in the pipeline, then Resume.',
    });
    expect(s.claude.calls.map((c) => c.role)).toEqual(['reviewer']);
    expect(repos.stageRuns.forRun(run.id).map((x) => [x.stageKind, x.pass, x.status])).toEqual([['review', 1, 'done']]);
    // No checkout of the pull request is left behind by the pause.
    expect(repos.stageRuns.forRun(run.id).every((x) => !x.worktreePath || !existsSync(x.worktreePath))).toBe(true);

    repos.pipelines.update(repos.pipelines.getDefault().id, { budgetUsd: 1 });
    s.ref.engine!.resume(run.id);
    await poll(() => status(repos, run.id), 'waiting_approval');
    // The reviewer is not asked again: its findings are validated, then fixed.
    expect(s.claude.calls.map((c) => c.role)).toEqual(['reviewer', 'validator', 'apply']);
    expect(repos.stageRuns.forRun(run.id).map((x) => [x.stageKind, x.pass, x.status])).toEqual([
      ['review', 1, 'done'],
      ['review', 2, 'done'],
      ['apply', 1, 'waiting'],
    ]);
    expect(repos.stageRuns.forRun(run.id)[1]!.findings!.map((f) => [f.id, f.verdict])).toEqual([
      ['F1', 'confirmed'],
      ['F2', 'dismissed'],
    ]);
  });

  it('starts no comments pass for a new comment while the run is at its budget', async () => {
    const [review, apply, ci, comments, final, gate] = stages() as [PipelineStage, PipelineStage, PipelineStage, PipelineStage, PipelineStage, PipelineStage];
    // Comments first, so that the stage is behind the run when the run pauses in its review.
    const s = setup('budget-comment', { stages: [comments, review, apply, ci, final, gate] });
    const { repos } = s;
    repos.pipelines.update(repos.pipelines.getDefault().id, { budgetUsd: 0.01 });
    await s.ref.engine!.start();
    const run = s.ref.engine!.startRun('o/r#7', null);
    await poll(() => status(repos, run.id), 'paused');
    expect(repos.pipelineRuns.get(run.id)).toMatchObject({ currentStage: 1, waitReason: expect.stringMatching(/^Budget reached/) });

    s.gh.threads = [
      { id: 'PRRT_1', path: 'calc.sh', line: 1, isOutdated: false, diffHunk: null, comments: [{ author: 'erin', body: 'Why?', createdAt: 1, url: null }] },
    ];
    s.newComment();
    await new Promise((r) => setTimeout(r, 150));
    expect(s.commentStarts).toEqual([]);
    expect(
      repos.stageRuns
        .forRun(run.id)
        .filter((x) => x.stageKind === 'comments')
        .map((x) => x.status),
    ).toEqual(['skipped']);
    // The same comment once there is money again: the pass starts.
    repos.pipelines.update(repos.pipelines.getDefault().id, { budgetUsd: 1 });
    s.newComment();
    await poll(() => s.commentStarts.length, 1);
    s.ref.engine!.stopListening();
  });

  it('turns a CI failure into a fix cycle with the failing logs', async () => {
    const s = setup('ci');
    s.repos.autonomy.set('github.push', 'act_and_report');
    s.gh.checksState = 'fail';
    const run = s.ref.engine!.startRun('o/r#7', null);
    // apply pushes at once (act and report), CI fails, back to apply with a CI finding.
    await poll(() => s.repos.stageRuns.forRun(run.id).filter((x) => x.stageKind === 'apply').length, 2);
    await poll(() => status(s.repos, run.id), 'paused');
    const r = s.repos.pipelineRuns.get(run.id)!;
    expect(r.cycle).toBe(1);
    expect(r.waitReason).toMatch(/Needs a human: 2 cycles without convergence \(CI failed\)/);
    const ci = s.repos.stageRuns.forRun(run.id).find((x) => x.stageKind === 'ci_watch')!;
    expect(s.repos.brainNotes.get(ci.noteId!)!.body).toContain('run 77: test.sh failed');
    const second = s.repos.stageRuns.forRun(run.id).filter((x) => x.stageKind === 'apply')[1]!;
    // Nothing left to change on the second attempt (the code is already fixed).
    expect(second.summary).toBe('No changes made');
  });
});

describe('pipeline autonomy mapping', { timeout: 30_000 }, () => {
  it('lets a stage lower the push level (never raise it), and keeps the lowered level on approval', async () => {
    const lowered = stages();
    lowered[1] = { ...lowered[1]!, autonomyOverride: 'propose' };
    const s = setup('lower', { stages: lowered });
    s.repos.autonomy.set('github.push', 'act_and_report');
    const run = s.ref.engine!.startRun('o/r#7', null);
    await poll(() => s.repos.pipelineRuns.get(run.id)!.state.waitingOn, 'proposal');
    const p = s.repos.proposals.list({ status: 'proposed' })[0]!;
    expect(p).toMatchObject({ taskKind: 'github.push', cap: 'propose' });
    await expect(s.proposals.approve(p.id, { raise: true })).rejects.toThrow(/pipeline stage limited to Propose/);
    expect(s.repos.autonomy.level('github.push')).toBe('act_and_report');
    await s.ref.engine!.stop(run.id);

    // An override above the kind's level changes nothing: Observe still refuses.
    const raised = stages();
    raised[1] = { ...raised[1]!, autonomyOverride: 'act_and_report' };
    const t = setup('raise', { stages: raised });
    const r2 = t.ref.engine!.startRun('o/r#7', null);
    await poll(() => status(t.repos, r2.id), 'paused');
    expect(t.repos.pipelineRuns.get(r2.id)!.waitReason).toMatch(/github.push is set to Observe/);
    await t.ref.engine!.stop(r2.id);
  });

  it('proposes the merge at the last gate at approval by default, even when github.merge runs without asking', async () => {
    const gateOnly = [{ ...defaultStages()[5]! }];
    const s = setup('merge', { stages: gateOnly, mergeable: true });
    s.repos.autonomy.set('github.merge', 'act_and_report');
    const run = s.ref.engine!.startRun('o/r#7', null);
    await poll(() => s.repos.pipelineRuns.get(run.id)!.state.waitingOn, 'gate');
    const p = s.repos.proposals.get(s.repos.pipelineRuns.get(run.id)!.state.mergeProposalId!)!;
    expect(p).toMatchObject({ taskKind: 'github.merge', status: 'proposed', cap: 'act_with_approval' });
    // The proposal names the commit, and that commit is what the merge is asked for, whatever the PR holds by then.
    expect(p.action).toEqual({ prId: 'o/r#7', head: PR_HEAD });
    expect(p.previewMd).toContain(PR_HEAD.slice(0, 12));
    expect(s.merged).toEqual([]);
    s.db.prepare('UPDATE prs SET head_sha = ? WHERE id = ?').run('f'.repeat(40), 'o/r#7');
    await s.proposals.approve(p.id);
    expect(s.merged).toEqual(['o/r#7']);
    expect(s.mergedAt).toEqual([PR_HEAD]);
    expect(s.repos.pipelineRuns.get(run.id)).toMatchObject({ status: 'done', summary: 'Merged' });

    // The gate's merge level is raised: it merges at once (github.merge allows it).
    const raised = [{ ...defaultStages()[5]!, params: { message: 'Ready to merge?', mergeLevel: 'act_and_report' as const } }];
    const t = setup('merge-raised', { stages: raised, mergeable: true });
    t.repos.autonomy.set('github.merge', 'act_and_report');
    const r2 = t.ref.engine!.startRun('o/r#7', null);
    await poll(() => status(t.repos, r2.id), 'done');
    expect(t.merged).toEqual(['o/r#7']);
    expect(t.repos.pipelineRuns.get(r2.id)!.summary).toBe('Merged');
  });

  it('caps writes per stage kind', () => {
    const [review, apply, ci, comments, , gate] = defaultStages();
    expect(STAGE_WRITES.review).toEqual([]);
    expect(stageCap(review!, 'github.pr_review_post')).toBeNull();
    expect(stageCap(apply!, 'github.push')).toBeNull();
    expect(effectiveStageLevel('act_and_report', { ...apply!, autonomyOverride: 'propose' }, 'github.push')).toBe('propose');
    expect(effectiveStageLevel('propose', { ...apply!, autonomyOverride: 'act_and_report' }, 'github.push')).toBe('propose');
    expect(effectiveStageLevel('act_and_report', gate!, 'github.merge')).toBe('act_with_approval');
    expect(effectiveStageLevel('observe', gate!, 'github.merge')).toBe('observe');
    expect(effectiveStageLevel('act_and_report', { ...gate!, autonomyOverride: 'propose' }, 'github.merge')).toBe('propose');
    expect(effectiveStageLevel('act_with_approval', comments!, 'github.comment_actions')).toBe('act_with_approval');
    expect(ci!.kind).toBe('ci_watch');
  });
});

describe('pipeline helpers', () => {
  it('chooses a different provider, else a different model, for the next stage', () => {
    const accts = [
      { id: 'a', provider: 'anthropic', kind: 'cli' as const, family: 'anthropic' as const },
      { id: 'o', provider: 'openai', kind: 'cli' as const, family: 'openai' as const },
      { id: 'k', provider: 'openai', kind: 'api' as const, family: 'openai' as const },
    ];
    const models = () => [
      { id: 'claude-sonnet-5', enabled: true },
      { id: 'claude-opus-5-5', enabled: true },
    ];
    const none = { providerId: null, accountId: null, modelId: null };
    expect(chooseModel({ explicit: none, previous: null, diversity: true, needsCli: false, accounts: accts, models })).toMatchObject({
      providerId: 'anthropic',
      modelId: null,
    });
    expect(
      chooseModel({ explicit: none, previous: { providerId: 'anthropic', modelId: null }, diversity: true, needsCli: true, accounts: accts, models }),
    ).toMatchObject({
      providerId: 'openai',
      accountId: 'o',
    });
    expect(
      chooseModel({
        explicit: none,
        previous: { providerId: 'anthropic', modelId: 'claude-opus-5-5' },
        diversity: true,
        needsCli: false,
        accounts: [accts[0]!],
        models,
      }),
    ).toMatchObject({
      providerId: 'anthropic',
      modelId: 'claude-sonnet-5',
    });
    expect(
      chooseModel({ explicit: none, previous: { providerId: 'anthropic', modelId: null }, diversity: false, needsCli: false, accounts: accts, models }),
    ).toMatchObject({ providerId: 'anthropic' });
    expect(chooseModel({ explicit: { ...none, accountId: 'k' }, previous: null, diversity: true, needsCli: true, accounts: accts, models })).toBeNull();
    expect(chooseModel({ explicit: none, previous: null, diversity: true, needsCli: true, accounts: [accts[2]!], models })).toBeNull();
  });

  it('reads validator verdicts and apply results defensively', () => {
    const f = (id: string) => ({
      id,
      severity: null,
      path: 'a',
      line: 1,
      body: id,
      verdict: 'unvalidated' as const,
      reason: null,
      proposedFix: null,
      isNew: false,
      source: 'review' as const,
    });
    const v = parseValidation(
      'ok\n```brian-validation\n{"verdicts":[{"id":"f1","verdict":"Confirmed","reason":"r"}],"new":[{"body":"n","path":"b/x.ts","line":3}]}\n```',
      [f('F1'), f('F2')],
      2,
    );
    expect(v.findings.map((x) => [x.id, x.verdict])).toEqual([
      ['F1', 'confirmed'],
      ['F2', 'unvalidated'],
    ]);
    expect(v.added).toMatchObject([{ id: 'N2.1', path: 'x.ts', line: 3, isNew: true }]);
    expect(parseValidation('no block', [f('F1')], 2).parseError).toMatch(/did not include/);
    const twice = parseValidation(
      '```brian-validation\n{"verdicts":[{"id":"F1","verdict":"confirmed"},{"id":"F1","verdict":"dismissed"},{"id":"F2","verdict":"dismissed"},{"id":"F2","verdict":"dismissed"}]}\n```',
      [f('F1'), f('F2')],
      2,
    );
    expect(twice.findings.map((x) => [x.id, x.verdict])).toEqual([
      ['F1', 'unvalidated'],
      ['F2', 'dismissed'],
    ]);
    const a = parseApply('done\n```brian-apply\n{"fixed":["F1","ZZ"],"skipped":[{"id":"F2","reason":""}]}\n```', [f('F1'), f('F2'), f('F3')]);
    expect(a).toMatchObject({
      fixed: ['F1'],
      skipped: [
        { id: 'F2', reason: 'No reason given' },
        { id: 'F3', reason: 'Not mentioned by the agent' },
      ],
      parseError: null,
    });
  });

  it('rolls up checks like GitHub', () => {
    expect(checksOf('s', [])).toMatchObject({ state: 'none' });
    expect(checksOf('s', [{ __typename: 'CheckRun', name: 'a', status: 'IN_PROGRESS' }]).state).toBe('pending');
    expect(checksOf('s', [{ __typename: 'StatusContext', context: 'ci', state: 'ERROR', targetUrl: 'u' }])).toMatchObject({
      state: 'fail',
      failing: [{ name: 'ci', runId: null }],
    });
    expect(checksOf('s', [{ __typename: 'CheckRun', name: 'a', status: 'COMPLETED', conclusion: 'NEUTRAL' }]).state).toBe('pass');
  });
});
