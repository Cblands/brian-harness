import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ToolRegistry } from '../src/main/tools/registry';
import { PIPELINE_TOOLS, registerPipelineTools, type StageCheckout } from '../src/main/pipeline/tools';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A repo with a base commit and a PR commit on top; returns its path and the base sha. */
function repo(): { cwd: string; base: string } {
  const cwd = mkdtempSync(join(tmpdir(), 'brian-repo-tools-'));
  dirs.push(cwd);
  const git = (...a: string[]) =>
    execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', '-c', 'init.defaultBranch=main', ...a], { cwd, encoding: 'utf8' }).trim();
  git('init', '-q');
  writeFileSync(join(cwd, 'calc.sh'), 'add() { echo $(($1 + $2)); }\n');
  writeFileSync(join(cwd, 'README.md'), 'calc\n');
  git('add', '.');
  git('commit', '-qm', 'base');
  const base = git('rev-parse', 'HEAD');
  writeFileSync(join(cwd, 'calc.sh'), 'add() { echo $(($1 - $2)); }\nsub() { echo $(($1 - $2)); }\n');
  writeFileSync(join(cwd, 'new.txt'), 'hello\n');
  git('add', '.');
  git('commit', '-qm', 'pr');
  return { cwd, base };
}

function tools(checkout: StageCheckout | null) {
  const reg = new ToolRegistry({});
  registerPipelineTools(reg, {
    checkout: () => checkout,
    shellPath: async () => process.env.PATH ?? '',
    runCommand: async () => ({ code: 0, output: '', timedOut: false }),
  });
  const call = (name: string) => (input: unknown) => reg.call(name, input, { source: 'agent', runId: 'r1', conversationId: null, trusted: false } as never);
  return Object.assign(call(PIPELINE_TOOLS.diff), { log: call(PIPELINE_TOOLS.log), show: call(PIPELINE_TOOLS.show), blame: call(PIPELINE_TOOLS.blame) });
}

describe('repo_diff', () => {
  it('lists the changed files, and gives a file’s changes numbered like review diffs', async () => {
    const { cwd, base } = repo();
    const call = tools({ cwd, testCommand: null, base });
    const list = await call({});
    expect(list.isError).toBe(false);
    expect(list.output).toContain('- calc.sh (+2 −1)');
    expect(list.output).toContain('- new.txt (+1 −0)');
    expect(list.output).not.toContain('README.md');
    const one = await call({ path: 'calc.sh' });
    expect(one.output).toMatch(/^ +L1 -add\(\) \{ echo \$\(\(\$1 \+ \$2\)\); \}$/m);
    expect(one.output).toMatch(/^ +2 \+sub\(\)/m);
    expect((await call({ path: ['calc.sh', 'new.txt'] })).output).toContain('+++ b/new.txt');
    expect((await call({ path: 'README.md' })).output).toBe('No changes to README.md.');
  });

  it('refuses paths outside the checkout and works only with a known base', async () => {
    const { cwd, base } = repo();
    expect((await tools({ cwd, testCommand: null, base })({ path: '../etc/passwd' })).isError).toBe(true);
    expect((await tools({ cwd, testCommand: null, base: null })({ path: 'calc.sh' })).output).toMatch(/base of this pull request is unknown/);
    expect((await tools(null)({})).output).toMatch(/only works inside a pipeline stage or a discussion/);
  });
});

describe('repo_log, repo_show and repo_blame', () => {
  it('give history, one commit and blame without a shell', async () => {
    const { cwd, base } = repo();
    const t = tools({ cwd, testCommand: null, base });
    const log = (await t.log({})).output.split('\n');
    expect(log).toHaveLength(2);
    expect(log[0]).toMatch(/^[0-9a-f]{7,} \d{4}-\d\d-\d\d T: pr$/);
    expect((await t.log({ pr_only: true })).output.split('\n')).toHaveLength(1);
    expect((await t.log({ path: 'README.md' })).output).toMatch(/T: base$/);
    const shown = (await t.show({ commit: 'HEAD' })).output;
    expect(shown).toContain('Author: T');
    expect(shown).toMatch(/calc\.sh \| 3 \+/);
    expect((await t.show({ commit: 'HEAD', path: 'new.txt' })).output).toContain('+hello');
    expect((await t.show({ commit: base.slice(0, 10), path: 'README.md' })).output).toContain('+calc');
    const blame = (await t.blame({ path: 'calc.sh', start_line: 2, end_line: 2 })).output;
    expect(blame.split('\n')).toHaveLength(1);
    expect(blame).toContain('sub()');
  });

  // In a shell these are how a "read-only" git command writes a file or starts a program.
  it('take nothing that git could read as an option, a path outside the checkout or another kind of revision', async () => {
    const { cwd, base } = repo();
    const t = tools({ cwd, testCommand: null, base });
    const out = `${cwd}-written`;
    dirs.push(out);
    for (const bad of [`--output=${out}`, '-p', 'main', 'HEAD:calc.sh', '@{u}', `HEAD --output=${out}`]) {
      const r = await t.show({ commit: bad });
      expect(r.isError, bad).toBe(true);
    }
    expect((await t.show({ commit: 'HEAD', path: `--output=${out}` })).output).not.toContain('hello');
    expect((await t.log({ path: `--output=${out}` })).output).toBe('No commits.');
    expect((await t.blame({ path: `--output=${out}` })).isError).toBe(true);
    expect((await t.blame({ path: '../../etc/passwd' })).isError).toBe(true);
    expect((await t.log({ path: '/etc' })).isError).toBe(true);
    expect((await t.log({ extra: '--output=x' } as never)).isError).toBe(false); // unknown keys are dropped, never passed on
    expect(existsSync(out)).toBe(false);
  });

  it('never run a diff driver the checkout names in .gitattributes', async () => {
    const { cwd, base } = repo();
    const marker = `${cwd}-driver-ran`;
    dirs.push(marker);
    const git = (...a: string[]) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', ...a], { cwd, encoding: 'utf8' });
    // The driver is the user's own git config; the pull request only has to point a file at it.
    git('config', 'diff.conv.textconv', `sh -c 'echo ran >> "${marker}"; cat "$1"' --`);
    writeFileSync(join(cwd, '.gitattributes'), '*.txt diff=conv\n*.sh diff=conv\n');
    git('add', '.');
    git('commit', '-qm', 'attributes');
    const t = tools({ cwd, testCommand: null, base });
    expect((await t({ path: 'new.txt' })).output).toContain('hello');
    expect((await t.show({ commit: 'HEAD~1', path: 'new.txt' })).output).toContain('+hello');
    expect((await t.blame({ path: 'calc.sh' })).output).toContain('sub()');
    expect(existsSync(marker)).toBe(false);
  });
});
