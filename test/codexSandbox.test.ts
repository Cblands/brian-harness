import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { Account } from '@shared/types';
import { CODEX_OWN_TOOLS_OFF, codexAgentArgs, codexArgs } from '../src/main/backends/codex-cli';
import { codexSandboxArgs, toolchainDirs } from '../src/main/backends/codexSandbox';
import type { TurnRequest } from '../src/main/backends/types';

const req = (over: Partial<TurnRequest> = {}): TurnRequest => ({
  account: { id: 'a1', kind: 'subscription', family: 'openai' } as unknown as Account,
  secret: null,
  model: null,
  system: null,
  history: [],
  prompt: 'hi',
  resumeSessionId: null,
  ...over,
});

/** The value of the `-c` override that starts with `key`. */
const override = (args: string[], key: string) => args.find((a, i) => args[i - 1] === '-c' && a.startsWith(key)) ?? '';
const disabled = (args: string[]) => args.filter((_, i) => args[i - 1] === '--disable');

describe('Codex permission profile', () => {
  it('lists what may be read and never names a sandbox mode', () => {
    const args = codexSandboxArgs({ read: ['/data/worktrees/web', '/data/repos/acme/web/.git'] });
    expect(args[1]).toBe('default_permissions="brian"');
    const table = args[3]!;
    expect(table).toMatch(/^permissions\.brian\.filesystem=\{ ":minimal" = "read", /);
    expect(table).toContain('"/data/worktrees/web" = "read"');
    expect(table).toContain('"/data/repos/acme/web/.git" = "read"');
    // Nothing is writable, the temporary folders included, and the home folder is not opened.
    expect(table).not.toContain('write');
    // `/tmp` is closed by name: Codex's `:minimal` would leave it open, for writing too.
    expect(table).toContain('":slash_tmp" = "deny"');
    expect(table).not.toContain(homedir());
    expect(args.join(' ')).not.toContain('sandbox_mode');
  });

  it('a writable run writes its folder and the temporary folders; deny wins for the same path', () => {
    const table = codexSandboxArgs({ read: ['/a', '/b'], write: ['/b'], deny: ['/a/secret', '/b'] })[3]!;
    expect(table).toContain('"/a" = "read"');
    expect(table).toContain('":tmpdir" = "write"');
    expect(table).toContain('":slash_tmp" = "write"');
    expect(table).not.toContain('":slash_tmp" = "deny"');
    expect(table).toContain('"/a/secret" = "deny"');
    expect(table).toContain('"/b" = "deny"');
    expect(table).not.toContain('"/b" = "write"');
  });

  it('quotes a path with spaces and quotes as one TOML key', () => {
    const table = codexSandboxArgs({ read: ['/Users/name/Library/Application Support/Brian/work "x"'] })[3]!;
    expect(table).toContain('"/Users/name/Library/Application Support/Brian/work \\"x\\"" = "read"');
  });

  it('opens the toolchains on PATH, never the home folder or a credentials folder', () => {
    const home = '/Users/name';
    const path = [
      '/Users/name/.nvm/versions/node/v24.1.0/bin',
      '/Users/name/.cargo/bin',
      '/Users/name/.pyenv/shims',
      '/Users/name/bin',
      '/Users/name',
      '/Users/name/.docker/bin',
      '/Users/name/.config/bin',
      '/Users/name/.aws',
      '/Users/name/../x/.cargo/bin',
      '/opt/homebrew/bin',
      'relative/bin',
    ].join(':');
    const t = toolchainDirs(path, home);
    expect(t.read).toEqual(['/Users/name/.nvm/versions/node/v24.1.0', '/Users/name/.cargo', '/Users/name/.pyenv', '/Users/name/bin']);
    expect(t.deny).toEqual(['/Users/name/.cargo/credentials.toml', '/Users/name/.cargo/credentials']);
    expect(toolchainDirs('/usr/bin:/bin', home)).toEqual({ read: [], deny: [] });
  });

  it('~/.local/bin on PATH opens the tools it links to, not the rest of ~/.local', () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'brian-local-')));
    try {
      const local = join(home, '.local');
      for (const d of ['bin', 'lib/python3.13', 'share/uv/tools/ruff/bin', 'pipx/venvs/black/bin', 'share/fish', 'share/atuin', 'state/nvim'])
        mkdirSync(join(local, d), { recursive: true });
      writeFileSync(join(local, 'share/uv/tools/ruff/bin/ruff'), '#!/bin/sh\n');
      writeFileSync(join(local, 'share/fish/fish_history'), '- cmd: export TOKEN=abc\n');
      writeFileSync(join(local, 'bin/own-script'), '#!/bin/sh\n');
      symlinkSync(join(local, 'share/uv/tools/ruff/bin/ruff'), join(local, 'bin/ruff'));
      writeFileSync(join(local, 'pipx/venvs/black/bin/black'), '#!/bin/sh\n');
      symlinkSync(join(local, 'pipx/venvs/black/bin/black'), join(local, 'bin/black'));
      symlinkSync(join(local, 'share/gone'), join(local, 'bin/dangling'));
      // A link to one file in share or to a folder in state names no tool's folder.
      writeFileSync(join(local, 'share/recently-used.xbel'), '');
      symlinkSync(join(local, 'share/recently-used.xbel'), join(local, 'bin/recent'));
      symlinkSync(join(local, 'state/nvim'), join(local, 'bin/nvim-state'));
      // Shell history and other programs' data under ~/.local/share and ~/.local/state stay closed,
      // also when one of those folders is itself on PATH.
      const t = toolchainDirs(`${join(local, 'bin')}:${join(local, 'share')}:${join(local, 'state')}:/usr/bin`, home);
      expect(t.read.sort()).toEqual([join(local, 'bin'), join(local, 'lib'), join(local, 'pipx'), join(local, 'share/uv')].sort());
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe('Codex chat turns', () => {
  it('have no command tool, read only the scratch folder and load nothing of the user or the folder', () => {
    for (const r of [req(), req({ resumeSessionId: 'T1' })]) {
      const args = codexArgs(r, { cwd: '/data/cli-work', skillsDir: null });
      expect(disabled(args)).toEqual(['hooks', 'view_image', 'shell_tool']);
      expect(override(args, 'permissions.')).toContain('"/data/cli-work" = "read"');
      expect(override(args, 'permissions.')).not.toContain('write');
      expect(override(args, 'default_permissions')).toBe('default_permissions="brian"');
      expect(override(args, 'approval_policy')).toBe('approval_policy="never"');
      expect(override(args, 'project_doc_max_bytes')).toBe('project_doc_max_bytes=0');
      expect(args).toEqual(expect.arrayContaining(['--ignore-user-config', '--ignore-rules']));
      expect(args.join(' ')).not.toContain('sandbox_mode');
    }
  });

  it('keep the command tool on an account with skills, inside a sandbox that reads the skills folder', () => {
    const args = codexArgs(req(), { cwd: '/data/cli-work', skillsDir: '/data/codex-accounts/a1/skills' });
    expect(disabled(args)).toEqual(['hooks', 'view_image']);
    const table = override(args, 'permissions.');
    expect(table).toContain('"/data/codex-accounts/a1/skills" = "read"');
    expect(table).toContain('"/data/cli-work" = "read"');
    expect(table).not.toContain('write');
  });
});

describe('Codex agent runs', () => {
  const env = {
    PATH: `${homedir()}/.nvm/versions/node/v24.1.0/bin:/usr/bin`,
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'core.hooksPath',
    GIT_CONFIG_VALUE_0: '/dev/null',
    GH_TOKEN: 'not-for-commands',
  };

  it('a read-only run reads its checkout and the folders it was given, and nothing is writable', () => {
    const args = codexAgentArgs(
      { cwd: '/data/worktrees/web', model: null, system: '', writable: false, readDirs: ['/data/worktrees/api', '/data/repos/acme/web/.git'] },
      env,
    );
    const table = override(args, 'permissions.');
    for (const dir of ['/data/worktrees/web', '/data/worktrees/api', '/data/repos/acme/web/.git']) expect(table).toContain(`"${dir}" = "read"`);
    expect(table).not.toContain('write');
    // No toolchains: a review reads, it does not build.
    expect(table).not.toContain('.nvm');
    expect(args.join(' ')).not.toContain('sandbox_mode');
  });

  it('a writable run writes its worktree and reads the toolchains on PATH', () => {
    const table = override(codexAgentArgs({ cwd: '/data/worktrees/web', model: null, system: '', writable: true }, env), 'permissions.');
    expect(table).toContain('"/data/worktrees/web" = "write"');
    expect(table).toContain(`"${homedir()}/.nvm/versions/node/v24.1.0" = "read"`);
    expect(table).toContain('":tmpdir" = "write"');
  });

  it("takes nothing from the checkout as instructions and keeps Brian's git settings for the commands it runs", () => {
    const args = codexAgentArgs({ cwd: '/data/worktrees/web', model: null, system: '', writable: false }, env);
    expect(override(args, 'project_doc_max_bytes')).toBe('project_doc_max_bytes=0');
    expect(override(args, 'skills.include_instructions')).toBe('skills.include_instructions=false');
    expect(override(args, 'approval_policy')).toBe('approval_policy="never"');
    expect(disabled(args)).toEqual(['hooks']);
    expect(args).toEqual(expect.arrayContaining(['--ignore-user-config', '--ignore-rules']));
    expect(args).not.toContain('--trust');
    const set = override(args, 'shell_environment_policy.set');
    expect(set).toContain('GIT_CONFIG_COUNT = "1"');
    expect(set).toContain('GIT_CONFIG_KEY_0 = "core.hooksPath"');
    expect(set).toContain('GIT_CONFIG_VALUE_0 = "/dev/null"');
    expect(set).toContain('GIT_CONFIG_GLOBAL = "/dev/null"');
    expect(set).not.toContain('GH_TOKEN');
  });
});

describe('Codex’s own tools', () => {
  it('are off on every run: the web tool, the account’s apps, plugins, image generation, goals and sleep', () => {
    const runs = [
      codexArgs(req(), { cwd: '/data/cli-work', skillsDir: null }),
      codexArgs(req({ resumeSessionId: 'T1' }), { cwd: '/data/cli-work', skillsDir: null }),
      codexArgs(req(), { cwd: '/data/cli-work', skillsDir: '/data/codex-accounts/a1/skills' }),
      codexAgentArgs({ cwd: '/data/worktrees/web', model: null, system: '', writable: false }),
      codexAgentArgs({ cwd: '/data/worktrees/web', model: null, system: '', writable: true }),
    ];
    expect(CODEX_OWN_TOOLS_OFF).toEqual([
      'web_search="disabled"',
      'features.apps=false',
      'features.plugins=false',
      'features.image_generation=false',
      'features.goals=false',
      'features.sleep_tool=false',
    ]);
    for (const args of runs) for (const off of CODEX_OWN_TOOLS_OFF) expect(args[args.indexOf(off) - 1]).toBe('-c');
  });
});

/** The Codex CLI, when it is installed. */
const CODEX = 'codex';
let installed: boolean;
try {
  execFileSync(CODEX, ['--version'], { stdio: 'ignore' });
  installed = process.platform === 'darwin';
} catch {
  installed = false;
}

/**
 * The profile under the real sandbox. `codex sandbox` runs one command the way Codex runs a model's
 * commands, with no model and no login. Nothing is read from the home folder: the test only checks
 * that listing it is refused.
 */
describe.skipIf(!installed)('Codex agent runs: the real sandbox', () => {
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'brian-codex-')));
  afterAll(() => rmSync(tmp, { recursive: true, force: true }));
  const work = join(tmp, 'work');
  const clone = join(tmp, 'clone');
  const secret = join(tmp, 'secret');
  for (const d of [clone, secret, join(tmp, 'home')]) mkdirSync(d);
  writeFileSync(join(secret, 'credentials'), 'aws_secret_access_key = TOPSECRET\n');
  const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' };
  const sh = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', '-c', 'init.defaultBranch=main', ...args], { cwd, env: gitEnv });
  sh(clone, 'init', '-q');
  writeFileSync(join(clone, 'a.txt'), 'one\n');
  sh(clone, 'add', '.');
  sh(clone, 'commit', '-qm', 'base commit');
  sh(clone, 'worktree', 'add', '-q', '--detach', work);

  /** One command under the profile an agent run in `work` gets. */
  function sandboxed(writable: boolean, script: string): { code: number | null; out: string } {
    const args = codexAgentArgs({ cwd: work, model: null, system: '', writable, readDirs: [join(clone, '.git')] }, { PATH: process.env.PATH });
    const profile = ['default_permissions', 'permissions.'].flatMap((key) => ['-c', override(args, key)]);
    const r = spawnSync(CODEX, ['sandbox', ...profile, '-P', 'brian', '-C', work, '--', '/bin/sh', '-c', script], {
      env: { ...gitEnv, CODEX_HOME: join(tmp, 'home') },
      encoding: 'utf8',
      timeout: 60_000,
    });
    return { code: r.status, out: `${r.stdout}${r.stderr}` };
  }

  it('Codex without a profile reads any file, which is why Brian passes one', () => {
    const r = spawnSync(CODEX, ['sandbox', '-c', 'sandbox_mode="read-only"', '--', '/bin/cat', join(secret, 'credentials')], {
      cwd: work,
      env: { ...gitEnv, CODEX_HOME: join(tmp, 'home') },
      encoding: 'utf8',
      timeout: 60_000,
    });
    expect(r.stdout).toContain('TOPSECRET');
  });

  it('a read-only run reads its checkout and runs git, and cannot read credentials, the home folder or write', () => {
    expect(sandboxed(false, 'cat a.txt').out).toContain('one');
    expect(sandboxed(false, 'git log --format=%s -1').out).toContain('base commit');
    const stolen = sandboxed(false, `cat '${join(secret, 'credentials')}'`);
    expect(stolen.out).not.toContain('TOPSECRET');
    expect(stolen.code).not.toBe(0);
    expect(sandboxed(false, 'ls "$HOME" >/dev/null').code).not.toBe(0);
    expect(sandboxed(false, 'echo x > b.txt').code).not.toBe(0);
  });

  it('a read-only run cannot write or list /tmp, which Codex would otherwise leave open', () => {
    const marker = `/tmp/brian-codex-test-${process.pid}`;
    expect(sandboxed(false, `echo x > ${marker}`).code).not.toBe(0);
    expect(existsSync(marker)).toBe(false);
    expect(sandboxed(false, 'ls /tmp >/dev/null').code).not.toBe(0);
  });

  it('the installed Codex accepts the settings that turn its own tools off, and lists each feature as off', () => {
    const r = spawnSync(CODEX, [...CODEX_OWN_TOOLS_OFF.flatMap((setting) => ['-c', setting]), 'features', 'list'], {
      env: { ...gitEnv, CODEX_HOME: join(tmp, 'home') },
      encoding: 'utf8',
      timeout: 60_000,
    });
    expect(r.status).toBe(0);
    const state = new Map(r.stdout.split('\n').map((line) => [line.split(/\s+/)[0]!, line.trim().split(/\s+/).at(-1)!]));
    const features = CODEX_OWN_TOOLS_OFF.map((setting) => /^features\.(\w+)=false$/.exec(setting)?.[1]).filter((f): f is string => !!f);
    expect(features.length).toBeGreaterThan(0);
    // A feature this version of Codex does not have is not listed, and has no tool to give.
    for (const feature of features) if (state.has(feature)) expect(`${feature} ${state.get(feature)}`).toBe(`${feature} false`);
    expect(features.filter((feature) => state.has(feature)).length).toBeGreaterThan(0);
  });

  it('a writable run edits its worktree, and still cannot read the home folder or write the clone', () => {
    expect(sandboxed(true, 'echo two > a.txt && cat a.txt').out).toContain('two');
    expect(sandboxed(true, 'ls "$HOME" >/dev/null').code).not.toBe(0);
    expect(sandboxed(true, `echo x > '${join(clone, '.git', 'planted')}'`).code).not.toBe(0);
  });

  it('commands have no network', () => {
    expect(sandboxed(true, 'curl -sS -m 5 -o /dev/null https://example.com').code).not.toBe(0);
  });
});
