import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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
  return (input: unknown) => reg.call(PIPELINE_TOOLS.diff, input, { source: 'agent', runId: 'r1', conversationId: null, trusted: false } as never);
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
