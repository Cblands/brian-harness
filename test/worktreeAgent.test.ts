import { execFileSync } from 'node:child_process';
import { UNTRUSTED_RULE } from '@shared/untrusted';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { Account, StreamEvent } from '@shared/types';
import { codexAgentArgs, codexAgentToolEvents } from '../src/main/backends/codex-cli';
import { WorktreeAgent, agentKind } from '../src/main/code/worktreeAgent';
import { GhClient } from '../src/main/github/client';
import { Jobs } from '../src/main/jobs/jobs';
import { testDb } from './helpers/db';

const tmp = mkdtempSync(join(tmpdir(), 'brian-wt-'));
afterAll(() => execFileSync('rm', ['-rf', tmp]));

const sh = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', '-c', 'init.defaultBranch=main', ...args], { cwd, encoding: 'utf8' });

function makeOrigin(name: string): { origin: string; checkout: string } {
  const root = join(tmp, name);
  const origin = join(root, 'origin.git');
  const seed = join(root, 'seed');
  execFileSync('mkdir', ['-p', origin, seed]);
  sh(origin, 'init', '--bare', '-q');
  sh(seed, 'init', '-q');
  writeFileSync(join(seed, 'a.txt'), 'one\n');
  sh(seed, 'add', '.');
  sh(seed, 'commit', '-qm', 'base');
  sh(seed, 'checkout', '-qb', 'feature');
  writeFileSync(join(seed, 'a.txt'), 'two\n');
  sh(seed, 'commit', '-qam', 'feature');
  sh(seed, 'remote', 'add', 'origin', origin);
  sh(seed, 'push', '-q', 'origin', 'main', 'feature');
  const checkout = join(root, 'checkout');
  sh(root, 'clone', '-q', origin, checkout);
  return { origin, checkout };
}

class FakeCli {
  calls: Record<string, unknown>[] = [];
  async *agent(_a: Account, opts: { cwd: string }): AsyncIterable<StreamEvent> {
    this.calls.push({ ...opts });
    await writeFile(join(String(opts.cwd), 'a.txt'), 'fixed\n');
    yield { type: 'text_delta', text: 'Looking.' };
    yield { type: 'tool_use', id: 't1', name: 'Edit', input: { file_path: join(String(opts.cwd), 'a.txt') } };
    yield { type: 'text_delta', text: 'Done: fixed a.txt' };
    yield { type: 'usage', usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, reportedCostUsd: 0.02 } };
    yield { type: 'done', servedModel: 'm' };
  }
}

function setup(localRepos: Record<string, string>) {
  // In-memory profile with GitHub settings pointing at the local checkout.
  const { repos } = testDb();
  repos.codeRepos.setLocalPaths(localRepos);
  const claude = new FakeCli();
  const codex = new FakeCli();
  const wa = new WorktreeAgent({
    repos,
    gh: new GhClient(async () => ''),
    userDataDir: join(tmp, `ud-${Math.random().toString(36).slice(2)}`),
    shellPath: async () => process.env.PATH ?? '',
    claude,
    codex,
    recordUsage: (_a, _m, _s, u) => (u.reportedCostUsd ?? 0) * 2,
  });
  const jobs = new Jobs(repos, () => {});
  const claudeAcct = repos.accounts.create({ provider: 'anthropic', kind: 'cli', label: 'Max', config: { configDir: null } });
  const codexAcct = repos.accounts.create({ provider: 'openai', kind: 'cli', label: 'Codex', config: { configDir: null } });
  const apiAcct = repos.accounts.create({ provider: 'openai', kind: 'api', label: 'Key', config: {} });
  return {
    repos,
    wa,
    jobs,
    claude,
    codex,
    accounts: { claude: repos.accounts.get(claudeAcct.id)!, codex: repos.accounts.get(codexAcct.id)!, api: repos.accounts.get(apiAcct.id)! },
  };
}

describe('WorktreeAgent', () => {
  it('runs an agent in a branch worktree, verifies with a command, commits and pushes plainly', async () => {
    const { origin, checkout } = makeOrigin('happy');
    const { repos, wa, jobs, claude, codex, accounts } = setup({ 'o/r': checkout });
    expect(agentKind(accounts.claude)).toBe('claude');
    expect(agentKind(accounts.codex)).toBe('codex');
    expect(agentKind(accounts.api)).toBeNull();

    const job = jobs.start({ id: 'j1', kind: 'pipeline_stage', prId: 'o/r#1', title: 't', detail: null, target: null });
    const wt = await wa.branchWorktree({ repo: 'o/r', number: 1, headRef: 'feature', baseRef: 'main' }, 'x1', () => {});
    expect(wt.head).toBe(sh(origin, 'rev-parse', 'feature').trim());
    const opts = {
      cwd: wt.worktree,
      prompt: 'fix',
      model: null,
      system: 'sys',
      allowedTools: ['Read'],
      settingsAllow: ['Bash(sh test.sh)'],
      writable: true,
      timeoutMs: 60_000,
      label: 'agent',
    };
    const r = await wa.run(accounts.claude, opts, job);
    expect(r).toMatchObject({ ok: true, final: 'Done: fixed a.txt', toolCalls: 1, costUsd: 0.04 });
    // A bare Read becomes one scoped to the worktree; credentials are denied.
    // Every agent run carries the rule for text it did not write, after the caller's own instructions.
    expect(claude.calls[0]).toMatchObject({
      appendSystem: `sys\n\n${UNTRUSTED_RULE}`,
      allowedTools: [],
      settingsAllow: [`Read(/${wt.worktree}/**)`, 'Bash(sh test.sh)'],
    });
    expect(claude.calls[0]!.settingsDeny).toEqual(expect.arrayContaining(['Read(~/.ssh/**)', 'Read(~/.claude/**)', 'Write(~/.netrc)']));
    // Codex gets the same request in its own shape; API accounts can't run an agent.
    await wa.run(accounts.codex, opts, job);
    expect(codex.calls[0]).toMatchObject({ system: `sys\n\n${UNTRUSTED_RULE}`, writable: true });
    expect(await wa.run(accounts.api, opts, job)).toMatchObject({ ok: false, retryable: true });

    expect(await wa.changedFiles(wt.worktree)).toEqual(['a.txt']);
    expect(await wa.runCommand(wt.worktree, 'grep -q fixed a.txt && echo ok', { timeoutMs: 10_000 })).toMatchObject({ code: 0, output: 'ok' });
    expect((await wa.runCommand(wt.worktree, 'echo bad >&2; exit 3', { timeoutMs: 10_000 })).code).toBe(3);
    const sha = await wa.commitAll(wt.worktree, ['Fix a.txt']);
    expect(sha).toMatch(/^[0-9a-f]{40}$/);
    expect(await wa.commitAll(wt.worktree, ['Nothing'])).toBeNull();

    const pushJob = jobs.start({ id: 'p1', kind: 'proposal', prId: null, title: 'push', detail: null, target: null, queued: false });
    const ctx = { proposalId: 'prop1', actor: 'user' as const, job: pushJob };
    // A push is for one commit. A worktree that has moved on since the proposal is not pushed under it.
    const before = sh(origin, 'rev-parse', 'feature').trim();
    writeFileSync(join(wt.worktree, 'late.txt'), 'added after the proposal was shown\n');
    const late = await wa.commitAll(wt.worktree, ['Late change']);
    await expect(wa.push(wt.worktree, 'feature', sha!, ctx, { stageRunId: 's1' })).rejects.toThrow(/not at .* the commit this push was proposed for/);
    expect(sh(origin, 'rev-parse', 'feature').trim()).toBe(before);
    expect(repos.audit.recent(5)[0]).toMatchObject({ taskKind: 'github.push', result: 'error' });
    await wa.push(wt.worktree, 'feature', late!, ctx, { stageRunId: 's1' });
    expect(sh(origin, 'rev-parse', 'feature').trim()).toBe(late);
    const audit = repos.audit.recent(5);
    expect(audit[0]).toMatchObject({ taskKind: 'github.push', result: 'ok', proposalId: 'prop1' });
    expect(audit[0]!.action).toMatchObject({ sha: late, push: `${late}:refs/heads/feature` });

    await wa.remove(wt.repoPath, wt.worktree);
    expect(existsSync(wt.worktree)).toBe(false);
    // The user's checkout is untouched.
    expect(sh(checkout, 'status', '--porcelain')).toBe('');
  });
});

describe('Codex agent', () => {
  it('builds exec args with a writable working folder and maps commands and edits to tool events', () => {
    const args = codexAgentArgs({ cwd: '/data/worktrees/web', model: 'gpt-5', system: 'be careful', writable: true, effort: 'max' });
    expect(args.slice(0, 2)).toEqual(['exec', '--json']);
    expect(args.slice(-7)).toEqual(['-m', 'gpt-5', '-c', 'model_reasoning_effort="high"', '-c', 'developer_instructions="be careful"', '-']);
    expect(args.find((a) => a.startsWith('permissions.'))).toContain('"/data/worktrees/web" = "write"');
    expect(codexAgentToolEvents({ type: 'item.started', item: { id: 'c1', type: 'command_execution', command: 'npm test' } })).toEqual([
      { type: 'tool_use', id: 'c1', name: 'Bash', input: { command: 'npm test' } },
    ]);
    expect(
      codexAgentToolEvents({
        type: 'item.completed',
        item: { id: 'c1', type: 'command_execution', command: 'npm test', exit_code: 1, aggregated_output: 'FAIL' },
      }),
    ).toEqual([{ type: 'tool_result', toolUseId: 'c1', output: 'exit 1: FAIL', isError: true }]);
    expect(
      codexAgentToolEvents({ type: 'item.completed', item: { id: 'f1', type: 'file_change', changes: [{ path: 'a.ts', kind: 'update' }] } })[0],
    ).toMatchObject({ name: 'Edit' });
  });
});
