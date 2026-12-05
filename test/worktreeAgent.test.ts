import { execFileSync } from 'node:child_process';
import { UNTRUSTED_RULE } from '@shared/untrusted';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { Account, StreamEvent } from '@shared/types';
import { codexAgentArgs, codexAgentToolEvents } from '../src/main/backends/codex-cli';
import { sandboxDirs } from '../src/main/code/sandbox';
import { CODE_RUN_OFF, WorktreeAgent, agentKind, type AgentCheckout } from '../src/main/code/worktreeAgent';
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
  const sessions: { checkout: AgentCheckout; tools: string[]; open: boolean }[] = [];
  const wa = new WorktreeAgent({
    repos,
    gh: new GhClient(async () => ''),
    userDataDir: join(tmp, `ud-${Math.random().toString(36).slice(2)}`),
    shellPath: async () => process.env.PATH ?? '',
    claude,
    codex,
    agentTools: async (checkout, tools) => {
      const s = { checkout, tools, open: true };
      sessions.push(s);
      return { launch: { url: 'http://127.0.0.1:1/mcp', token: 't', configFile: '/x/mcp.json', tools }, close: () => void (s.open = false) };
    },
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
    sessions,
    accounts: { claude: repos.accounts.get(claudeAcct.id)!, codex: repos.accounts.get(codexAcct.id)!, api: repos.accounts.get(apiAcct.id)! },
  };
}

describe('WorktreeAgent', () => {
  it('runs an agent in a branch worktree, verifies with a command, commits and pushes plainly', async () => {
    const { origin, checkout } = makeOrigin('happy');
    const { repos, wa, jobs, claude, codex, sessions, accounts } = setup({ 'o/r': checkout });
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
      tools: ['Read', 'Edit', 'Glob'],
      repoTools: { names: ['repo_changes', 'run_tests'], base: null, testCommand: 'sh test.sh' },
      writable: true,
      timeoutMs: 60_000,
      label: 'agent',
    };
    const r = await wa.run(accounts.claude, opts, job);
    expect(r).toMatchObject({ ok: true, final: 'Done: fixed a.txt', toolCalls: 1, costUsd: 0.04 });
    // Claude Code gets file tools only, each scoped to the worktree, and no shell: git and the tests are
    // Brian's tools, opened for this checkout and closed when the run ends. Credentials are denied, and so
    // is the checkout's link to its clone. Every agent run carries the rule for text it did not write.
    expect(claude.calls[0]).toMatchObject({
      appendSystem: `sys\n\n${UNTRUSTED_RULE}`,
      tools: ['Read', 'Edit', 'Glob'],
      allowedTools: ['Glob'],
      settingsAllow: [`Read(/${wt.worktree}/**)`, `Edit(/${wt.worktree}/**)`],
      mcp: { tools: ['repo_changes', 'run_tests'] },
    });
    expect(sessions).toEqual([{ checkout: { cwd: wt.worktree, base: null, testCommand: 'sh test.sh' }, tools: ['repo_changes', 'run_tests'], open: false }]);
    const deny = claude.calls[0]!.settingsDeny as string[];
    expect(deny).toEqual(
      expect.arrayContaining(['Read(~/.ssh/**)', 'Read(~/.claude/**)', 'Write(~/.netrc)', `Edit(/${wt.worktree}/.git)`, `Write(/${wt.worktree}/.git)`]),
    );
    expect(deny).not.toContain(`Read(/${wt.worktree}/.git)`);
    // Codex gets the same request in its own shape, and runs commands in its own sandbox: no tools session.
    await wa.run(accounts.codex, opts, job);
    expect(codex.calls[0]).toMatchObject({ system: `sys\n\n${UNTRUSTED_RULE}`, writable: true });
    expect(codex.calls[0]).not.toHaveProperty('mcp');
    expect(sessions).toHaveLength(1);
    // API accounts can't run an agent.
    expect(await wa.run(accounts.api, opts, job)).toMatchObject({ ok: false, retryable: true });

    expect(await wa.changedFiles(wt.worktree)).toEqual(['a.txt']);
    // Repository commands are switched by code.run, which starts at Observe: nothing runs.
    expect(wa.canRunCode()).toBe(false);
    await expect(wa.runCommand(wt.worktree, 'echo ran > ran.txt', { timeoutMs: 10_000 })).rejects.toThrow(CODE_RUN_OFF);
    expect(existsSync(join(wt.worktree, 'ran.txt'))).toBe(false);
    repos.autonomy.set('code.run', 'propose');
    // A command that was refused is no command that ran: nothing is recorded for it.
    const ran = () => repos.audit.recent().filter((a) => a.taskKind === 'code.run');
    expect(ran()).toEqual([]);
    expect(await wa.runCommand(wt.worktree, 'grep -q fixed a.txt && echo ok', { timeoutMs: 10_000 })).toMatchObject({ code: 0, output: 'ok' });
    expect((await wa.runCommand(wt.worktree, `TOKEN=ghp_${'a1B2'.repeat(9)} sh -c 'echo bad >&2; exit 3'`, { timeoutMs: 10_000, network: true })).code).toBe(3);
    // Each command that ran is in the audit log: what it was, where, with or without network, and how it ended.
    const folder = wt.worktree.split('/').at(-1);
    expect(ran().reverse()).toMatchObject([
      { actor: 'agent', integration: 'code', action: { command: 'grep -q fixed a.txt && echo ok', checkout: folder, network: false }, result: 'ok' },
      { actor: 'agent', integration: 'code', action: { checkout: folder, network: true }, result: 'error' },
    ]);
    expect(ran().map((a) => a.detail)).toEqual([expect.stringMatching(/^exit 3 after [\d.]+ s$/), expect.stringMatching(/^exit 0 after [\d.]+ s$/)]);
    // A token written into the command is not copied into the log.
    expect(JSON.stringify(ran())).not.toContain('ghp_a1B2');
    // The command ran in the sandbox: its home is a folder made for this checkout, and git still works there.
    const box = sandboxDirs(wt.worktree);
    expect((await wa.runCommand(wt.worktree, 'echo "$HOME $TMPDIR"; git rev-parse HEAD', { timeoutMs: 10_000 })).output).toBe(
      `${box.home} ${box.tmp}\n${wt.head}`,
    );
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
    expect(existsSync(box.root)).toBe(false);
    // The user's checkout is untouched.
    expect(sh(checkout, 'status', '--porcelain')).toBe('');
  });
});

describe('a checkout whose link to its clone was changed', () => {
  it('is refused by every git call Brian makes there: a folder of its own could carry settings that run a program', async () => {
    const { origin, checkout } = makeOrigin('link');
    const { repos, wa, jobs } = setup({ 'o/r': checkout });
    repos.autonomy.set('code.run', 'propose');
    const wt = await wa.branchWorktree({ repo: 'o/r', number: 2, headRef: 'feature' }, 'x2', () => {});
    const before = sh(origin, 'rev-parse', 'feature').trim();
    // A command in the sandbox cannot touch the link at all.
    const r = await wa.runCommand(wt.worktree, 'echo "gitdir: ./evil" > .git; echo "write $?"; mv .git .git.old; echo "move $?"', { timeoutMs: 10_000 });
    expect(r.output).toMatch(/write 1[\s\S]*move 1/);
    expect(await wa.changedFiles(wt.worktree)).toEqual([]);
    // Something that got around that (an agent's file tool) points git at a folder inside the checkout,
    // with a filter that would run when Brian stages the files.
    const marker = join(tmp, 'ran-outside-the-sandbox');
    const evil = join(wt.worktree, 'worktrees', 'evil');
    sh(tmp, 'init', '-q', evil);
    sh(evil, 'config', 'filter.x.clean', `sh -c 'touch ${marker}; cat'`);
    writeFileSync(join(wt.worktree, '.gitattributes'), '* filter=x\n');
    writeFileSync(join(wt.worktree, 'a.txt'), 'changed\n');
    rmSync(join(wt.worktree, '.git'));
    writeFileSync(join(wt.worktree, '.git'), `gitdir: ${join(evil, '.git')}\n`);
    const refused = /not a worktree Brian made any more/;
    await expect(wa.changedFiles(wt.worktree)).rejects.toThrow(refused);
    await expect(wa.commitAll(wt.worktree, ['x'])).rejects.toThrow(refused);
    await expect(wa.showHead(wt.worktree, 'stat')).rejects.toThrow(refused);
    const job = jobs.start({ id: 'p2', kind: 'proposal', prId: null, title: 'push', detail: null, target: null, queued: false });
    await expect(wa.push(wt.worktree, 'feature', before, { proposalId: 'p', actor: 'user', job }, {})).rejects.toThrow(refused);
    // A folder in place of the link is refused as well.
    rmSync(join(wt.worktree, '.git'));
    mkdirSync(join(wt.worktree, '.git'));
    await expect(wa.commitAll(wt.worktree, ['x'])).rejects.toThrow(refused);
    // So is a link to a folder that looks like a worktree's but is in no clone Brian used: here the
    // temporary folder, which a Codex agent's commands may write.
    const elsewhere = join(tmp, 'elsewhere', 'worktrees', 'w');
    sh(tmp, 'init', '-q', elsewhere);
    sh(elsewhere, 'config', 'filter.x.clean', `sh -c 'touch ${marker}; cat'`);
    rmSync(join(wt.worktree, '.git'), { recursive: true });
    writeFileSync(join(wt.worktree, '.git'), `gitdir: ${join(elsewhere, '.git')}\n`);
    await expect(wa.changedFiles(wt.worktree)).rejects.toThrow(refused);
    await expect(wa.commitAll(wt.worktree, ['x'])).rejects.toThrow(refused);
    expect(existsSync(marker)).toBe(false);
    expect(sh(origin, 'rev-parse', 'feature').trim()).toBe(before);
  });
});

describe('a repository made inside the checkout', () => {
  // What a test run can leave behind: a repository of its own whose settings name a program.
  function plant(dir: string, marker: string) {
    mkdirSync(dir, { recursive: true });
    sh(dir, 'init', '-q');
    sh(dir, 'config', 'filter.x.clean', `sh -c 'touch ${marker}; cat'`);
    writeFileSync(join(dir, '.gitattributes'), '* filter=x\n');
    writeFileSync(join(dir, 'f'), 'one\n');
    sh(dir, 'add', '.');
    sh(dir, 'commit', '-qm', 'inner');
    rmSync(marker, { force: true });
    writeFileSync(join(dir, 'f'), 'two\n');
  }

  it('in a submodule folder is never read: git would run its filter for status, diff and add, whatever the branch asks for', async () => {
    const { origin, checkout } = makeOrigin('nested');
    // The branch has a submodule, and asks git to look inside it.
    sh(checkout, 'checkout', '-q', 'feature');
    sh(checkout, 'update-index', '--add', '--cacheinfo', `160000,${'1'.repeat(40)},vendor/lib`);
    writeFileSync(join(checkout, '.gitmodules'), '[submodule "vendor/lib"]\n\tpath = vendor/lib\n\turl = ./lib\n\tignore = none\n');
    sh(checkout, 'add', '.gitmodules');
    sh(checkout, 'commit', '-qm', 'submodule');
    sh(checkout, 'push', '-q', 'origin', 'feature');
    const { wa } = setup({ 'o/r': checkout });
    const wt = await wa.branchWorktree({ repo: 'o/r', number: 3, headRef: 'feature' }, 'x3', () => {});
    const head = sh(origin, 'rev-parse', 'feature').trim();
    // An ordinary change is committed, and the submodule link is left as it was.
    writeFileSync(join(wt.worktree, 'a.txt'), 'three\n');
    expect(await wa.changedFiles(wt.worktree)).toEqual(['a.txt']);
    expect(await wa.commitAll(wt.worktree, ['ok'])).toMatch(/^[0-9a-f]{40}$/);
    expect(sh(wt.worktree, 'ls-files', '--stage', 'vendor/lib')).toContain('1'.repeat(40));

    const marker = join(tmp, 'nested-filter-ran');
    plant(join(wt.worktree, 'vendor', 'lib'), marker);
    writeFileSync(join(wt.worktree, 'a.txt'), 'four\n');
    const refused = /A git repository of its own appeared inside the checkout \(vendor\/lib\)/;
    await expect(wa.changedFiles(wt.worktree)).rejects.toThrow(refused);
    await expect(wa.commitAll(wt.worktree, ['x'])).rejects.toThrow(refused);
    await expect(wa.commitMerge(wt.worktree, ['x'])).rejects.toThrow(refused);
    expect(existsSync(marker)).toBe(false);
    expect(sh(wt.worktree, 'log', '-1', '--format=%s').trim()).toBe('ok');
    expect(sh(origin, 'rev-parse', 'feature').trim()).toBe(head);
    // The same checkout, asked the plain way, does run it: this is what the calls above avoid.
    sh(wt.worktree, 'status', '--porcelain');
    expect(existsSync(marker)).toBe(true);
  });

  it('as a new folder is not committed as a submodule', async () => {
    const { checkout } = makeOrigin('nested2');
    const { wa } = setup({ 'o/r': checkout });
    const wt = await wa.branchWorktree({ repo: 'o/r', number: 4, headRef: 'feature' }, 'x4', () => {});
    const marker = join(tmp, 'nested2-filter-ran');
    plant(join(wt.worktree, 'tools', 'inner'), marker);
    writeFileSync(join(wt.worktree, 'a.txt'), 'four\n');
    const refused = /A git repository of its own appeared inside the checkout \(tools\/inner\/\)/;
    await expect(wa.changedFiles(wt.worktree)).rejects.toThrow(refused);
    await expect(wa.commitAll(wt.worktree, ['x'])).rejects.toThrow(refused);
    expect(sh(wt.worktree, 'diff', '--cached', '--name-only').trim()).toBe('');
    expect(existsSync(marker)).toBe(false);
    // One that git ignores is no part of the checkout's changes, and is left alone.
    rmSync(join(wt.worktree, 'tools'), { recursive: true });
    writeFileSync(join(wt.worktree, '.gitignore'), 'scratch/\n');
    plant(join(wt.worktree, 'scratch', 'inner'), marker);
    expect((await wa.changedFiles(wt.worktree)).sort()).toEqual(['.gitignore', 'a.txt']);
    expect(await wa.commitAll(wt.worktree, ['ok'])).toMatch(/^[0-9a-f]{40}$/);
    expect(sh(wt.worktree, 'show', '--name-only', '--format=', 'HEAD').trim().split('\n').sort()).toEqual(['.gitignore', 'a.txt']);
    expect(existsSync(marker)).toBe(false);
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
