import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { TASK_KINDS } from '@shared/autonomy';
import { ensureSandboxDirs, removeSandboxDirs, SANDBOX_EXEC, sandboxDirs, sandboxedCommand, sandboxProfile } from '../src/main/code/sandbox';
import { cliBaseEnv } from '../src/main/platform/shellEnv';

const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'brian-sbx-test-')));
const checkout = join(tmp, 'checkout');
mkdirSync(join(checkout, '.git'), { recursive: true });
writeFileSync(join(checkout, '.git', 'config'), '[core]\n');
writeFileSync(join(checkout, 'a.txt'), 'one\n');
const outside = join(tmp, 'outside.txt');
writeFileSync(outside, 'not for the sandbox\n');
afterAll(async () => {
  await removeSandboxDirs(checkout);
  rmSync(tmp, { recursive: true, force: true });
});

const base = () => ({
  ...cliBaseEnv('/usr/bin:/bin:/usr/sbin:/sbin'),
  GH_TOKEN: 'x',
  NPM_TOKEN: 'x',
  HTTPS_PROXY: 'http://127.0.0.1:3128',
  NO_PROXY: 'localhost',
  npm_config_proxy: 'http://localhost:8118',
});

function run(command: string, network = false): Promise<{ code: number; out: string }> {
  const boxed = sandboxedCommand({ cwd: checkout, command, base: base(), network });
  return new Promise((resolve) => {
    execFile(boxed.file, boxed.args, { cwd: checkout, env: boxed.env, timeout: 20_000 }, (err, stdout, stderr) => {
      const code = !err ? 0 : typeof (err as { code?: unknown }).code === 'number' ? (err as unknown as { code: number }).code : 1;
      resolve({ code, out: `${stdout}${stderr}`.trim() });
    });
  });
}

describe('the sandbox profile', () => {
  it('denies everything, then opens the listed folders, this Mac’s own network, and no keychain', () => {
    const p = sandboxProfile({ read: ['/Users/x/.nvm/versions/node/v1'], write: ['/data/wt', '/private/tmp/b/home'], protect: ['/data/wt/.git'] });
    expect(p.startsWith('(version 1)\n(deny default)\n')).toBe(true);
    expect(p).toContain('(subpath "/Users/x/.nvm/versions/node/v1")');
    // The checkout is writable, its .git is not, but stays readable.
    expect(p).toContain(
      '(allow file-read* file-write* (require-all (subpath "/data/wt") (require-not (literal "/data/wt/.git")) (require-not (subpath "/data/wt/.git"))))',
    );
    expect(p).toContain('(allow file-read* (literal "/data/wt/.git") (subpath "/data/wt/.git"))');
    expect(p).toContain('(allow network-outbound (remote ip "localhost:*"))');
    expect(p).not.toContain('(allow network*)');
    expect(p).not.toMatch(/SecurityServer|securityd|keychain/i);
    // No folder under a home folder is opened unless it was asked for.
    expect(p.match(/"\/Users[^"]*"/g)).toEqual(['"/Users/x/.nvm/versions/node/v1"']);
    // Setup gets outbound network, and name lookups with it.
    const net = sandboxProfile({ read: [], write: ['/data/wt'], network: true });
    expect(net).toContain('(allow network-outbound (remote ip "*:*"))');
    expect(net).not.toContain('(allow network*)');
    expect(net).toContain('com.apple.dnssd.service');
  });

  it('passes on no credentials, and no proxy when there is no network to reach one', () => {
    const offline = sandboxedCommand({ cwd: checkout, command: 'true', base: base() });
    const dirs = sandboxDirs(checkout);
    expect(offline.file).toBe(SANDBOX_EXEC);
    expect(offline.args.slice(0, 1)).toEqual(['-p']);
    expect(offline.args.slice(2)).toEqual(['/bin/sh', '-c', 'true']);
    expect(offline.env).toMatchObject({ HOME: dirs.home, TMPDIR: dirs.tmp, CI: '1', GIT_CONFIG_KEY_0: 'core.hooksPath' });
    expect(Object.keys(offline.env).filter((k) => /TOKEN|PROXY/i.test(k))).toEqual([]);
    const online = sandboxedCommand({ cwd: checkout, command: 'true', base: base(), network: true });
    expect(online.env).toMatchObject({ HTTPS_PROXY: 'http://127.0.0.1:3128' });
    expect(online.env).not.toHaveProperty('NPM_TOKEN');
    // A version manager on PATH is told where its folder is, because HOME has moved.
    const home = join(tmp, 'home');
    mkdirSync(join(home, '.rustup'), { recursive: true });
    mkdirSync(join(home, '.cargo', 'bin'), { recursive: true });
    const rust = sandboxedCommand({ cwd: checkout, command: 'true', base: { PATH: `${home}/.cargo/bin:/usr/bin:/bin` }, home });
    expect(rust.env.RUSTUP_HOME).toBe(join(home, '.rustup'));
    expect(rust.args[1]).toContain(`(subpath ${JSON.stringify(join(home, '.rustup'))})`);
    expect(rust.args[1]).toContain(`(subpath ${JSON.stringify(join(home, '.cargo'))})`);
  });

  it('keeps its home and temporary folders private, and refuses ones it did not make', async () => {
    const dirs = ensureSandboxDirs(checkout);
    expect(dirs.root).toMatch(/^\/private\/tmp\/brian-sbx-[0-9a-f]{12}$/);
    for (const d of [dirs.root, dirs.home, dirs.tmp]) expect(statSync(d).mode & 0o777).toBe(0o700);
    const other = join(tmp, 'other');
    const theirs = sandboxDirs(other);
    mkdirSync(theirs.root, { mode: 0o755 });
    try {
      expect(() => ensureSandboxDirs(other)).toThrow(/not a private folder/);
    } finally {
      rmSync(theirs.root, { recursive: true, force: true });
    }
    await removeSandboxDirs(checkout);
    expect(existsSync(dirs.root)).toBe(false);
  });

  it('code.run is on the dial, and starts at Observe', () => {
    expect(TASK_KINDS.find((k) => k.kind === 'code.run')).toMatchObject({ integration: 'code', def: 'observe' });
  });
});

describe.skipIf(process.platform !== 'darwin' || !existsSync(SANDBOX_EXEC))('a command in the sandbox', () => {
  it('works in its checkout, with a home and a temporary folder of its own', async () => {
    const dirs = sandboxDirs(checkout);
    const r = await run('cat a.txt && echo two > b.txt && cat b.txt && echo "$HOME" && echo x > "$HOME/cache" && echo y > "$TMPDIR/t" && echo done');
    expect(r).toEqual({ code: 0, out: `one\ntwo\n${dirs.home}\ndone` });
  });

  it('cannot read the home folder or any file outside what it was given', async () => {
    const r = await run(`ls ${JSON.stringify(homedir())}; echo "home $?"; cat ${JSON.stringify(outside)}; echo "file $?"; ls /private/tmp; echo "tmp $?"`);
    expect(r.out).toMatch(/home 1[\s\S]*file 1[\s\S]*tmp 1/);
    expect(r.out).not.toContain('not for the sandbox');
  });

  it('cannot read a credentials file that sits inside a toolchain folder it may read', async () => {
    // A cargo folder on PATH is opened for reading; the login cargo keeps in it is closed again.
    const home = join(tmp, 'cargo-home');
    mkdirSync(join(home, '.cargo', 'bin'), { recursive: true });
    writeFileSync(join(home, '.cargo', 'config.toml'), 'plain settings\n');
    writeFileSync(join(home, '.cargo', 'credentials.toml'), 'token = "registry login"\n');
    const boxed = sandboxedCommand({
      cwd: checkout,
      command: `cat ${home}/.cargo/config.toml; cat ${home}/.cargo/credentials.toml; echo "exit $?"`,
      base: { PATH: `${home}/.cargo/bin:/usr/bin:/bin` },
      home,
    });
    const out = await new Promise<string>((resolve) =>
      execFile(boxed.file, boxed.args, { cwd: checkout, env: boxed.env }, (_e, stdout, stderr) => resolve(`${stdout}${stderr}`)),
    );
    expect(out).toContain('plain settings');
    expect(out).toContain('exit 1');
    expect(out).not.toContain('registry login');
  });

  it('cannot write outside its checkout, nor to the checkout’s git folder', async () => {
    const target = join(tmp, 'written.txt');
    const r = await run(
      `echo x > ${JSON.stringify(target)}; echo "out $?"; echo x > .git/config; echo "git $?"; mv .git .git2; echo "move $?"; cat .git/config`,
    );
    expect(r.out).toMatch(/out 1[\s\S]*git 1[\s\S]*move 1[\s\S]*\[core\]/);
    expect(existsSync(target)).toBe(false);
  });

  it('reaches a server on this Mac and nothing beyond it', async () => {
    const server = createServer((socket) => socket.end('hello from this Mac\n'));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;
    try {
      const local = await run(`/usr/bin/nc -w 5 127.0.0.1 ${port}`);
      expect(local.out).toBe('hello from this Mac');
      // 192.0.2.1 is a documentation address: nothing answers there. The sandbox refuses the connection itself.
      const far = await run('/usr/bin/nc -v -w 5 192.0.2.1 80; echo "exit $?"');
      expect(far.out).toMatch(/not permitted/i);
      expect(far.out).toContain('exit 1');
    } finally {
      server.close();
    }
  });

  it('with network, reaches addresses but no Unix socket on this Mac: Docker’s would be a way out', async () => {
    const path = join(tmp, 'daemon.sock');
    const server = createServer((socket) => socket.end('hello from a daemon\n'));
    await new Promise<void>((resolve) => server.listen(path, resolve));
    try {
      for (const network of [false, true]) {
        const r = await run(`/usr/bin/nc -U '${path}' < /dev/null; echo "exit $?"`, network);
        expect(r.out).not.toContain('hello from a daemon');
        expect(r.out).toContain('exit 1');
      }
      // An address beyond this Mac is no longer refused by the sandbox (nothing answers at this one).
      const far = await run('/usr/bin/nc -v -G 2 -w 2 192.0.2.1 80; echo "exit $?"', true);
      expect(far.out).not.toMatch(/not permitted/i);
    } finally {
      server.close();
    }
  }, 20_000);
});
