import { execFile, execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { git } from '../src/main/platform/git';
import { cliBaseEnv, envForUntrustedCode } from '../src/main/platform/shellEnv';

/**
 * Git LFS for real: a branch tracks a file with LFS and names, in its `.lfsconfig`, the server the
 * file's content comes from. With the user's LFS set up as `git lfs install` sets it up, a plain
 * checkout asks that server. Brian's git, and the git an agent or a repository's command starts, must not.
 */
const installed = (() => {
  try {
    execFileSync('git', ['lfs', 'version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

const PATH = process.env.PATH ?? '';
const POINTER = 'version https://git-lfs.github.com/spec/v1';
// Never the synchronous form while the server below must answer: it runs in this process.
const run = promisify(execFile);

describe.skipIf(!installed)('Git LFS: the real git-lfs', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'brian-lfs-'));
  const origin = join(tmp, 'origin');
  // What `git lfs install` writes into the user's global configuration.
  const userConfig = join(tmp, 'user.gitconfig');
  const before = process.env.GIT_CONFIG_GLOBAL;
  const asked: string[] = [];
  let server: Server;

  const plain = (cwd: string, args: string[], env: NodeJS.ProcessEnv = {}) =>
    execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', '-c', 'init.defaultBranch=main', ...args], {
      cwd,
      encoding: 'utf8',
      stdio: 'pipe',
      timeout: 60_000,
      env: { ...process.env, GIT_CONFIG_GLOBAL: userConfig, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0', ...env },
    });

  beforeAll(async () => {
    writeFileSync(
      userConfig,
      '[filter "lfs"]\n\tclean = git-lfs clean -- %f\n\tsmudge = git-lfs smudge -- %f\n\tprocess = git-lfs filter-process\n\trequired = true\n',
    );
    // The server the branch names. It has nothing to give; what matters is whether it is asked.
    server = createServer((req, res) => {
      asked.push(`${req.method} ${req.url}`);
      req.resume();
      res.writeHead(404, { 'content-type': 'application/vnd.git-lfs+json' });
      res.end('{"message":"not here"}');
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));

    mkdirSync(origin);
    plain(origin, ['init', '-q']);
    writeFileSync(join(origin, '.gitattributes'), '*.bin filter=lfs diff=lfs merge=lfs -text\n');
    writeFileSync(join(origin, '.lfsconfig'), `[lfs]\n\turl = http://127.0.0.1:${(server.address() as AddressInfo).port}/lfs\n`);
    writeFileSync(join(origin, 'asset.bin'), 'the real content of the asset\n');
    plain(origin, ['add', '.']);
    plain(origin, ['commit', '-qm', 'an asset in LFS']);
    expect(plain(origin, ['show', 'HEAD:asset.bin'])).toContain(POINTER);
    // Used by Brian's git below: it reads the user's global configuration from where the environment says it is.
    process.env.GIT_CONFIG_GLOBAL = userConfig;
  }, 60_000);

  afterAll(() => {
    if (before === undefined) delete process.env.GIT_CONFIG_GLOBAL;
    else process.env.GIT_CONFIG_GLOBAL = before;
    server.close();
    execFileSync('rm', ['-rf', tmp]);
  });

  it('the trap is armed: a plain clone asks the server the branch names', async () => {
    // The server has no content, so the checkout fails. It was asked, which is the point.
    await run('git', ['clone', '-q', origin, 'plain-clone'], {
      cwd: tmp,
      timeout: 60_000,
      env: { ...process.env, GIT_CONFIG_GLOBAL: userConfig, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' },
    }).catch(() => undefined);
    expect(asked.length).toBeGreaterThan(0);
  }, 90_000);

  it('Brian’s git checks out the pointer and asks no server', async () => {
    asked.length = 0;
    const clone = join(tmp, 'brian-clone');
    await git(tmp, ['clone', '-q', origin, clone], { path: PATH });
    expect(readFileSync(join(clone, 'asset.bin'), 'utf8')).toContain(POINTER);
    const worktree = join(tmp, 'brian-worktree');
    await git(clone, ['worktree', 'add', '--detach', worktree, 'HEAD'], { path: PATH });
    await git(worktree, ['checkout', '--detach', 'HEAD'], { path: PATH });
    await git(worktree, ['reset', '--hard', 'HEAD'], { path: PATH });
    expect(readFileSync(join(worktree, 'asset.bin'), 'utf8')).toContain(POINTER);
    expect(asked).toEqual([]);
  }, 90_000);

  it('so does git started by an agent or by a repository’s command, which has no global configuration at all', async () => {
    asked.length = 0;
    const env = envForUntrustedCode(cliBaseEnv(PATH));
    const clone = join(tmp, 'cli-clone');
    await run('git', ['clone', '-q', origin, clone], { cwd: tmp, env, timeout: 60_000 });
    await run('git', ['checkout', '--detach', 'HEAD'], { cwd: clone, env, timeout: 60_000 });
    expect(readFileSync(join(clone, 'asset.bin'), 'utf8')).toContain(POINTER);
    expect(asked).toEqual([]);
  }, 90_000);
});
