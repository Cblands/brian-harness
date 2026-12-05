import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { Account, StreamEvent } from '@shared/types';
import { mergeBadge } from '@shared/mergeBadge';
import { hasConflictMarkers } from '../src/main/platform/git';
import { GhClient } from '../src/main/github/client';
import { CONFLICT_GIT_TOOLS, ConflictResolver } from '../src/main/github/conflicts';
import { PrActions } from '../src/main/github/prActions';
import { PrReviewer } from '../src/main/github/reviews';
import { FakeBackend } from './helpers/backends';
import { prRow, testDb } from './helpers/db';
import { testOrchestrator } from './helpers/orchestrator';
import { makeWrites } from './helpers/writes';
import { Jobs, STOPPED } from '../src/main/jobs/jobs';

/** The head commit of the test PR as Brian last saw it. */
const PR_HEAD = 'b2'.repeat(20);

const tmp = mkdtempSync(join(tmpdir(), 'brian-conflicts-'));
afterAll(() => execFileSync('rm', ['-rf', tmp]));

const sh = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', '-c', 'init.defaultBranch=main', ...args], { cwd, encoding: 'utf8' });

/** A bare "GitHub" origin with main and feature diverging on the same line of a.txt. */
function makeOrigin(name: string, conflict = true): { origin: string; checkout: string } {
  const root = join(tmp, name);
  const origin = join(root, 'origin.git');
  const seed = join(root, 'seed');
  execFileSync('mkdir', ['-p', origin, seed]);
  sh(origin, 'init', '--bare', '-q');
  sh(seed, 'init', '-q');
  writeFileSync(join(seed, 'a.txt'), 'one\nshared\nthree\n');
  writeFileSync(join(seed, 'b.txt'), 'untouched\n');
  sh(seed, 'add', '.');
  sh(seed, 'commit', '-qm', 'base');
  sh(seed, 'checkout', '-qb', 'feature');
  writeFileSync(join(seed, 'a.txt'), 'one\nfeature change\nthree\n');
  sh(seed, 'commit', '-qam', 'feature');
  sh(seed, 'checkout', '-q', 'main');
  writeFileSync(join(seed, conflict ? 'a.txt' : 'b.txt'), conflict ? 'one\nmain change\nthree\n' : 'main only\n');
  sh(seed, 'commit', '-qam', 'main');
  sh(seed, 'remote', 'add', 'origin', origin);
  sh(seed, 'push', '-q', 'origin', 'main', 'feature');
  // The user's own checkout, mapped in Settings (Brian never clones in these tests).
  const checkout = join(root, 'checkout');
  sh(root, 'clone', '-q', origin, checkout);
  return { origin, checkout };
}

interface AgentCall {
  cwd: string;
  prompt: string;
  tools: string[];
  allowedTools: string[];
  settingsAllow?: string[];
  settingsDeny?: string[];
  mcp?: { tools: string[] } | null;
}

/** Stands in for Claude Code: keeps both sides of every conflict hunk. */
class FakeAgent {
  calls: AgentCall[] = [];
  mode: 'resolve' | 'leave' | 'hang' = 'resolve';
  async *agent(_a: Account, opts: AgentCall, signal: AbortSignal): AsyncIterable<StreamEvent> {
    this.calls.push(opts);
    if (this.mode === 'hang') {
      await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve()));
      yield { type: 'error', kind: 'aborted', message: 'Aborted' };
      return;
    }
    if (this.mode === 'resolve') {
      const text = await readFile(join(opts.cwd, 'a.txt'), 'utf8');
      await writeFile(join(opts.cwd, 'a.txt'), text.replace(/^(<{7}|={7}|>{7}).*\n/gm, ''));
    }
    yield { type: 'text_delta', text: 'Let me look at the files.' };
    yield { type: 'text_delta', text: '## Summary\nKept both lines.\n\n## Files\n### a.txt\nBoth.\n\n## Risks\nNone.' };
    yield { type: 'usage', usage: { input: 1000, output: 100, cacheRead: 0, cacheWrite: 0, reportedCostUsd: 0.03 } };
    yield { type: 'done', servedModel: 'claude-sonnet-5' };
  }
}

class WriteGh extends GhClient {
  merged: string[] = [];
  closed: string[] = [];
  constructor() {
    super(async () => '');
  }
  override async mergePr(url: string, method: string, head: string) {
    this.merged.push(`${url} ${method} at ${head}`);
  }
  override async closePr(url: string) {
    this.closed.push(url);
  }
  override async prDetails() {
    return { title: 't', body: '', author: 'x', baseRefName: 'main', headRefName: 'f', headRefOid: 's', files: [], commits: [] };
  }
  override async prDiff() {
    return 'diff';
  }
}

function setup(localRepos: Record<string, string> = {}) {
  const { db, repos, tracker } = testDb();
  const gh = new WriteGh();
  const agent = new FakeAgent();
  const jobs = new Jobs(repos, () => {});
  const notes: string[] = [];
  const usage: number[] = [];
  const acct = repos.accounts.create({ provider: 'anthropic', kind: 'cli', label: 'Max', config: { configDir: null } });
  repos.codeRepos.setLocalPaths(localRepos);
  const toolSessions: { cwd: string; tools: string[]; open: boolean }[] = [];
  const resolver = new ConflictResolver({
    repos,
    gh,
    claude: agent,
    agentTools: async (checkout, tools) => {
      const session = { cwd: checkout.cwd, tools, open: true };
      toolSessions.push(session);
      return { launch: { url: 'http://127.0.0.1:1/mcp', token: 't', configFile: '/data/mcp-tokens/a.json', tools }, close: () => void (session.open = false) };
    },
    userDataDir: join(tmp, `ud-${Math.random().toString(36).slice(2)}`),
    shellPath: async () => process.env.PATH ?? '',
    notifier: {
      notify: (n: { title: string }) => {
        notes.push(n.title);
        return true;
      },
    },
    tracker,
    jobs,
    recordUsage: (_a, _m, _s, u) => usage.push(u.reportedCostUsd ?? 0),
    onChanged: () => {},
  });
  const base = {
    repo: 'o/r',
    title: 'Feature',
    url: 'https://github.com/o/r/pull/9',
    authorLogin: 'me',
    reviewDecision: 'APPROVED' as const,
    headRef: 'feature',
    headSha: PR_HEAD,
    mergeable: 'CONFLICTING',
    mergeState: 'DIRTY',
    nodeId: 'PR_n',
  };
  repos.prs.upsert(prRow({ ...base, number: 9, isMine: true }), Date.now());
  repos.prs.upsert(prRow({ ...base, number: 10, isMine: false, authorLogin: 'bob' }), Date.now());
  return { db, repos, tracker, gh, agent, jobs, resolver, acct, notes, usage, toolSessions };
}

describe('merge badge', () => {
  it('separates approval from mergeability', () => {
    const b = (mergeState: string | null, mergeable: string | null = null, isDraft = false) => mergeBadge({ mergeState, mergeable, isDraft, closedAt: null });
    expect(b('CLEAN')).toMatchObject({ label: 'mergeable', tone: 'ok', canMerge: true, conflicts: false });
    expect(b('HAS_HOOKS')?.canMerge).toBe(true);
    expect(b('UNSTABLE')).toMatchObject({ label: 'mergeable · checks failing', canMerge: true });
    expect(b('BEHIND')).toMatchObject({ label: 'behind base', canMerge: false });
    expect(b('BLOCKED')).toMatchObject({ label: 'blocked', canMerge: false });
    expect(b('DIRTY')).toMatchObject({ label: 'conflicts', conflicts: true, canMerge: false });
    expect(b('UNKNOWN', 'CONFLICTING')?.conflicts).toBe(true);
    expect(b('UNKNOWN')).toMatchObject({ tone: 'muted', canMerge: false });
    expect(b('DRAFT', null, true)).toBeNull();
    expect(mergeBadge({ mergeState: 'CLEAN', mergeable: null, isDraft: false, closedAt: 5 })).toBeNull();
  });
});

describe('ConflictResolver', () => {
  it('resolves in a worktree, commits locally, reports, and pushes only when allowed (plain push)', async () => {
    const { origin, checkout } = makeOrigin('happy');
    const { repos, agent, resolver, notes, usage, db, toolSessions } = setup({ 'o/r': checkout });
    const originHead = sh(origin, 'rev-parse', 'feature').trim();
    expect(() => resolver.start('o/r#10', { accountId: null, modelId: null })).toThrow(/your own PRs/);

    const r = await resolver.start('o/r#9', { accountId: null, modelId: null }).done;
    expect(r).toMatchObject({ status: 'ready', files: ['a.txt'], modelId: 'claude-sonnet-5', errorText: null });
    // File tools only, and no shell: Read/Edit/Write leave --allowedTools and come back scoped to the worktree
    // (agentPermissions.ts); git is Brian's tools, opened for this worktree and closed after the run.
    expect(agent.calls[0]!.tools).toEqual(['Read', 'Edit', 'Write', 'Glob', 'Grep']);
    expect(agent.calls[0]!.allowedTools).toEqual(['Glob', 'Grep']);
    expect(agent.calls[0]!.mcp?.tools).toEqual(CONFLICT_GIT_TOOLS);
    expect(toolSessions).toEqual([{ cwd: r.worktreePath, tools: CONFLICT_GIT_TOOLS, open: false }]);
    expect(agent.calls[0]!.settingsAllow).toEqual(['Read', 'Edit', 'Write'].map((t) => `${t}(/${r.worktreePath}/**)`));
    expect(agent.calls[0]!.settingsDeny).toEqual(expect.arrayContaining(['Read(~/.ssh/**)', 'Edit(~/.aws/**)']));
    expect(agent.calls[0]!.prompt).toContain('- a.txt');
    expect(existsSync(r.worktreePath!)).toBe(true);
    const merged = readFileSync(join(r.worktreePath!, 'a.txt'), 'utf8');
    expect(hasConflictMarkers(merged)).toBe(false);
    expect(merged).toContain('feature change');
    expect(merged).toContain('main change');
    // A two-parent merge commit exists locally; nothing reached origin yet.
    expect(sh(r.worktreePath!, 'rev-list', '--parents', '-n1', 'HEAD').trim().split(' ')).toHaveLength(3);
    expect(sh(origin, 'rev-parse', 'feature').trim()).toBe(originHead);
    // The user's checkout is untouched (still on main, clean).
    expect(sh(checkout, 'status', '--porcelain')).toBe('');

    const note = repos.brainNotes.get(r.noteId!)!;
    expect(note.kind).toBe('conflict_resolution');
    expect(note.body.startsWith('## Summary\nKept both lines.')).toBe(true);
    expect(note.body).toContain('## How the conflicts were resolved');
    expect(notes).toEqual(['Conflicts resolved (not pushed): o/r#9']);
    expect(usage).toEqual([0.03]);
    expect((db.prepare("SELECT COUNT(*) AS n FROM app_events WHERE kind = 'pr_conflicts_resolved'").get() as { n: number }).n).toBe(1);

    const { writes } = makeWrites(repos, { conflictResolver: resolver });
    await expect(writes.pushConflictResolution(r.id)).rejects.toThrow(/set to Observe/);
    expect(sh(origin, 'rev-parse', 'feature').trim()).toBe(originHead);
    repos.autonomy.set('github.push', 'act_with_approval');
    const { run: pushed } = await writes.pushConflictResolution(r.id);
    expect(pushed).toMatchObject({ status: 'pushed', worktreePath: null });
    // The conflicts badge clears at once (GitHub recomputes; the next poll brings the real state).
    expect(repos.prs.get('o/r#9')).toMatchObject({ mergeState: 'UNKNOWN', mergeable: 'UNKNOWN' });
    expect(existsSync(r.worktreePath!)).toBe(false);
    const newHead = sh(origin, 'rev-parse', 'feature').trim();
    expect(sh(origin, 'merge-base', '--is-ancestor', originHead, newHead)).toBe(''); // fast-forward, no force
    expect(sh(origin, 'merge-base', '--is-ancestor', 'main', newHead)).toBe('');
    const audit = db.prepare("SELECT result FROM audit_log WHERE task_kind = 'github.push'").all() as { result: string }[];
    expect(audit.map((a) => a.result)).toEqual(['ok']);
    // The proposal named the merge commit, and that commit is what was pushed.
    const proposal = repos.proposals.list({}).find((p) => p.taskKind === 'github.push')!;
    expect(proposal.action).toEqual({ conflictId: r.id, sha: newHead });
    expect(proposal.previewMd).toContain(newHead.slice(0, 12));
  });

  it('refuses to push over a branch that moved on GitHub', async () => {
    const { origin, checkout } = makeOrigin('moved');
    const { repos, resolver, db } = setup({ 'o/r': checkout });
    const r = await resolver.start('o/r#9', { accountId: null, modelId: null }).done;
    // Someone pushes to the PR branch meanwhile.
    const other = join(tmp, 'moved', 'other');
    sh(join(tmp, 'moved'), 'clone', '-q', '-b', 'feature', origin, other);
    writeFileSync(join(other, 'c.txt'), 'new\n');
    sh(other, 'add', '.');
    sh(other, '-c', 'user.name=O', 'commit', '-qm', 'more');
    sh(other, 'push', '-q', 'origin', 'feature');
    const moved = sh(origin, 'rev-parse', 'feature').trim();
    repos.autonomy.set('github.push', 'act_with_approval');
    await expect(makeWrites(repos, { conflictResolver: resolver }).writes.pushConflictResolution(r.id)).rejects.toThrow(/changed on GitHub/);
    expect(sh(origin, 'rev-parse', 'feature').trim()).toBe(moved);
    expect(repos.conflicts.get(r.id)!.status).toBe('ready');
    expect((db.prepare("SELECT result FROM audit_log WHERE task_kind = 'github.push'").get() as { result: string }).result).toBe('error');
  });

  it('fails (keeping the worktree) when markers remain, and reports a clean merge without the agent', async () => {
    const { checkout } = makeOrigin('left');
    const s = setup({ 'o/r': checkout });
    s.agent.mode = 'leave';
    const r = await s.resolver.start('o/r#9', { accountId: null, modelId: null }).done;
    expect(r.status).toBe('error');
    expect(r.errorText).toMatch(/left conflict markers in: a\.txt/);
    expect(existsSync(r.worktreePath!)).toBe(true);
    await s.resolver.discard(r.id);
    expect(existsSync(r.worktreePath!)).toBe(false);

    const clean = makeOrigin('clean', false);
    const c = setup({ 'o/r': clean.checkout });
    const r2 = await c.resolver.start('o/r#9', { accountId: null, modelId: null }).done;
    expect(r2).toMatchObject({ status: 'clean', files: [] });
    expect(c.agent.calls).toHaveLength(0);
  });

  it('stops a running resolution from the jobs registry and cleans up', async () => {
    const { checkout } = makeOrigin('stop');
    const { resolver, agent, jobs, repos } = setup({ 'o/r': checkout });
    agent.mode = 'hang';
    const { run, done } = resolver.start('o/r#9', { accountId: null, modelId: null });
    expect(() => resolver.start('o/r#9', { accountId: null, modelId: null })).toThrow(/Already resolving/);
    await expect.poll(() => agent.calls.length).toBe(1);
    expect(jobs.list()).toMatchObject([{ id: run.id, kind: 'conflict_resolution', title: 'Resolve conflicts o/r#9', cancellable: true }]);
    expect(jobs.cancel(run.id)).toBe(true);
    const r = await done;
    expect(r).toMatchObject({ status: 'error', errorText: STOPPED, worktreePath: null });
    expect(jobs.list()).toEqual([]);
    expect(repos.conflicts.latestForPr('o/r#9')!.status).toBe('error');
  });

  it('marks runs interrupted by a quit as failed at startup', async () => {
    const { repos, resolver } = setup();
    const r = repos.conflicts.create({ prId: 'o/r#9', headRef: 'feature', baseRef: 'main', headSha: null, accountId: null, modelId: null });
    await resolver.recoverInterrupted();
    expect(repos.conflicts.get(r.id)).toMatchObject({ status: 'error', errorText: 'Interrupted (app quit)' });
  });
});

describe('PrActions', () => {
  it('merges and closes only my PRs, in write mode, when mergeable, with audit', async () => {
    const { repos, gh, tracker, db } = setup();
    let polls = 0;
    let changes = 0;
    // The background poll never resolves here: merge must not wait for it.
    const prActions = new PrActions({ repos, gh, tracker, afterWrite: () => (polls++, new Promise<void>(() => {})), onChanged: () => changes++ });
    const { writes } = makeWrites(repos, { prActions });
    const actions = { merge: (id: string) => writes.mergeOrClose(id, 'merge'), close: (id: string) => writes.mergeOrClose(id, 'close') };
    await expect(actions.merge('o/r#9')).rejects.toThrow(/set to Observe/);
    repos.autonomy.set('github.merge', 'act_with_approval');
    repos.autonomy.set('github.close', 'act_with_approval');
    await expect(actions.close('o/r#10')).rejects.toThrow(/your own PRs/);
    await expect(actions.merge('o/r#9')).rejects.toThrow(/Not mergeable right now \(conflicts\)/);
    const pr = repos.prs.get('o/r#9')!;
    repos.prs.upsert({ ...pr, mergeable: 'MERGEABLE', mergeState: 'CLEAN' }, Date.now());
    // A double click while the first merge is in flight is refused.
    const first = actions.merge('o/r#9');
    await expect(actions.merge('o/r#9')).rejects.toThrow(/Already merging/);
    await first;
    // Out of the open list immediately, marked merged; no waiting for the next poll.
    expect(repos.prs.listOpen().map((p) => p.id)).not.toContain('o/r#9');
    expect(repos.prs.get('o/r#9')).toMatchObject({ closedAt: expect.any(Number) });
    expect(polls).toBe(1);
    expect(changes).toBe(1);
    await expect(actions.close('o/r#9')).rejects.toThrow(/already closed/);
    repos.prs.upsert({ ...repos.prs.get('o/r#10')!, isMine: true, url: 'https://github.com/o/r/pull/10' }, Date.now());
    await actions.close('o/r#10');
    expect(repos.prs.listOpen().map((p) => p.id)).not.toContain('o/r#10');
    // The merge is asked for at the commit the proposal showed; GitHub refuses it if the head has moved.
    expect(gh.merged).toEqual([`https://github.com/o/r/pull/9 SQUASH at ${PR_HEAD}`]);
    expect(repos.proposals.list({}).find((p) => p.taskKind === 'github.merge')).toMatchObject({ action: { prId: 'o/r#9', head: PR_HEAD } });
    expect(gh.closed).toEqual(['https://github.com/o/r/pull/10']);
    expect(polls).toBe(2);
    const audit = db.prepare('SELECT task_kind, result, proposal_id IS NOT NULL AS p FROM audit_log ORDER BY rowid').all();
    expect(audit).toEqual([
      { task_kind: 'github.merge', result: 'ok', p: 1 },
      { task_kind: 'github.close', result: 'ok', p: 1 },
    ]);
    // Each ran as a Processes job (outside the concurrency limit), and its proposal is executed.
    expect(repos.processes.list().filter((x) => x.kind === 'proposal' && x.status === 'completed')).toHaveLength(2);
  });
});

describe('Jobs', () => {
  it('stops a running PR review and records it as stopped', async () => {
    const { repos, jobs, tracker } = setup();
    class Hang extends FakeBackend {
      started = false;
      override async *script(_req: unknown, signal: AbortSignal): AsyncIterable<StreamEvent> {
        this.started = true;
        await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve()));
        yield { type: 'error', kind: 'aborted', message: 'Aborted' };
      }
    }
    const backend = new Hang('claude-cli');
    const orchestrator = testOrchestrator({ repos, backends: [backend], tracker });
    const reviewer = new PrReviewer({ repos, gh: new WriteGh(), orchestrator, notifier: { notify: () => {} }, tracker, jobs, onChanged: () => {} });
    const { review, done } = reviewer.start('o/r#10', { accountId: null, providerId: 'anthropic', modelId: 'claude-sonnet-5' });
    await expect.poll(() => backend.started).toBe(true);
    expect(jobs.list().map((j) => [j.kind, j.title])).toEqual([['pr_review', 'Review o/r#10']]);
    jobs.cancel(review.id);
    expect(await done).toMatchObject({ status: 'error', errorText: STOPPED });
    expect(jobs.list()).toEqual([]);
    expect(jobs.cancel(review.id)).toBe(false);
  });
});
