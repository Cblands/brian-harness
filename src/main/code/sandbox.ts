import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { redactSecrets } from '@shared/redact';
import { toolchainDirs } from '../backends/codexSandbox';
import { envForUntrustedCode } from '../platform/shellEnv';

/**
 * The sandbox a repository's commands run in (setup, lint, tests).
 *
 * Those commands are code from a branch, and after a fix agent has worked they are code a model wrote
 * from text it was given: review comments, CI logs, alert text. So they run under the macOS sandbox
 * (`sandbox-exec`) with a profile that denies everything and then opens:
 *
 * - reads: the system folders, the toolchains on PATH that live under the home folder, the checkout,
 *   and what git needs from the clone's git folder (see `cloneGitReads`);
 * - writes: the checkout except its `.git` entry, and a home folder and a temporary folder made for
 *   this checkout (`HOME` and `TMPDIR` point at them);
 * - network: this Mac only (`localhost`), because test suites start servers there. Setup alone gets
 *   outbound network: it downloads dependencies, and it runs before a fix agent has changed anything.
 *   The profile cannot close single ports on this Mac (a `deny` for one port does not override the
 *   `allow` for localhost), so a service that listens here, a proxy included, can be reached.
 *
 * Nothing else under the home folder can be read, the keychain is not reachable, and the credentials
 * in Brian's environment are not passed on.
 */

export const SANDBOX_EXEC = '/usr/bin/sandbox-exec';

/** Where the tools live and what they load when they start. Real paths: the sandbox matches those, not `/etc` or `/var`. */
const SYSTEM_READ = [
  '/System',
  '/Library',
  '/usr',
  '/opt',
  '/Applications',
  '/bin',
  '/sbin',
  '/dev',
  '/private/etc',
  '/private/var/db/timezone',
  '/private/var/select',
  '/private/var/run/com.apple.security.cryptexd',
];
const SYSTEM_READ_FILES = ['/', '/private/var/db/xcode_select_link', '/private/var/run/resolv.conf'];
/** Devices a command writes to. */
const DEVICES = ['/dev/null', '/dev/tty', '/dev/dtracehelper', '/dev/urandom', '/dev/random'];
/** System services every program needs: user lookups, notifications, logging. The keychain is not among them. */
const SERVICES = ['com.apple.system.opendirectoryd.libinfo', 'com.apple.system.notification_center', 'com.apple.logd'];
/** What outbound connections need on top: name lookups and certificate checks. */
const NETWORK_SERVICES = [
  'com.apple.dnssd.service',
  'com.apple.trustd',
  'com.apple.trustd.agent',
  'com.apple.SystemConfiguration.configd',
  'com.apple.SystemConfiguration.DNSConfiguration',
];

/**
 * Version managers whose shims find their files through `$HOME`. The sandbox moves `HOME`, so each one
 * found on PATH is told where its folder is, and that folder is opened for reading.
 */
const MANAGERS: readonly { onPath: string; dir: string; env: string }[] = [
  { onPath: '.cargo/bin', dir: '.rustup', env: 'RUSTUP_HOME' },
  { onPath: '.pyenv/shims', dir: '.pyenv', env: 'PYENV_ROOT' },
  { onPath: '.rbenv/shims', dir: '.rbenv', env: 'RBENV_ROOT' },
  { onPath: '.asdf/shims', dir: '.asdf', env: 'ASDF_DATA_DIR' },
  { onPath: '.volta/bin', dir: '.volta', env: 'VOLTA_HOME' },
];

/** Proxy settings as the environment carries them, npm's own spelling included. */
const PROXY_VARS = /^((https?|all|no)_proxy|npm_config_(https?[-_])?(no)?proxy)$/i;

export interface SandboxProfile {
  /** Folders that may be read. */
  read: string[];
  /** Folders that may be read and written. */
  write: string[];
  /** Paths inside a writable folder that stay read-only (the checkout's `.git`). */
  protect?: string[];
  /** Files and folders closed even inside a readable folder. */
  deny?: string[];
  /** Outbound network. Without it only this Mac is reachable. */
  network?: boolean;
}

/** A path as a quoted profile string. */
const q = (p: string) => JSON.stringify(p);
const subpaths = (dirs: string[]) => dirs.map((d) => `(subpath ${q(d)})`).join(' ');
const within = (paths: string[]) => paths.map((p) => `(literal ${q(p)}) (subpath ${q(p)})`).join(' ');

/** The profile text for `sandbox-exec -p`. Every path must be a real path (symlinks resolved). */
export function sandboxProfile(p: SandboxProfile): string {
  const protect = p.protect ?? [];
  const except = protect.map((x) => `(require-not (literal ${q(x)})) (require-not (subpath ${q(x)}))`).join(' ');
  const lines = [
    '(version 1)',
    '(deny default)',
    '(allow process-exec process-fork)',
    '(allow signal (target same-sandbox))',
    '(allow process-info* (target same-sandbox))',
    '(allow sysctl-read)',
    // Programs walk the folders above the ones they use; names and sizes only, no content.
    '(allow file-read-metadata)',
    `(allow file-read* ${SYSTEM_READ_FILES.map((f) => `(literal ${q(f)})`).join(' ')})`,
    `(allow file-read* ${subpaths([...SYSTEM_READ, ...p.read])})`,
    ...p.write.map((d) => `(allow file-read* file-write* (require-all (subpath ${q(d)}) ${except}))`),
    ...(protect.length ? [`(allow file-read* ${within(protect)})`] : []),
    `(allow file-write-data file-ioctl ${DEVICES.map((d) => `(literal ${q(d)})`).join(' ')})`,
    '(allow pseudo-tty)',
    '(allow ipc-posix-sem)',
    `(allow mach-lookup ${SERVICES.map((s) => `(global-name ${q(s)})`).join(' ')})`,
    '(allow system-socket)',
    // A test may listen, and talk to what listens on this Mac.
    '(allow network-bind (local ip "*:*"))',
    '(allow network-inbound (local ip "localhost:*"))',
    '(allow network-outbound (remote ip "localhost:*"))',
  ];
  if (p.network) {
    lines.push(
      // Addresses only. `network*` would also open every Unix socket on this Mac, and some of those
      // are a way out of the sandbox: Docker's will start a container with the home folder mounted.
      '(allow network-outbound (remote ip "*:*"))',
      '(allow network-inbound (local ip "*:*"))',
      `(allow mach-lookup ${NETWORK_SERVICES.map((s) => `(global-name ${q(s)})`).join(' ')})`,
      '(allow network-outbound (literal "/private/var/run/mDNSResponder"))',
    );
  }
  if (p.deny?.length) lines.push(`(deny file-read* file-write* ${within(p.deny)})`);
  return lines.join('\n');
}

export interface SandboxDirs {
  root: string;
  home: string;
  tmp: string;
}

/**
 * The home and temporary folders of one checkout's commands. They sit under `/private/tmp` with a
 * short name: tools put sockets in `TMPDIR`, and a socket's path may be 104 characters at most.
 */
export function sandboxDirs(cwd: string): SandboxDirs {
  const root = `/private/tmp/brian-sbx-${createHash('sha256').update(cwd).digest('hex').slice(0, 12)}`;
  return { root, home: join(root, 'home'), tmp: join(root, 'tmp') };
}

/** Makes the folders, for the owner only. `/private/tmp` is shared, so a folder someone else made there is refused. */
export function ensureSandboxDirs(cwd: string): SandboxDirs {
  const dirs = sandboxDirs(cwd);
  for (const d of [dirs.root, dirs.home, dirs.tmp]) {
    mkdirSync(d, { recursive: true, mode: 0o700 });
    const st = lstatSync(d);
    if (!st.isDirectory() || st.uid !== process.getuid?.() || (st.mode & 0o077) !== 0)
      throw new Error(`${d} is not a private folder of this user; remove it and try again`);
  }
  return dirs;
}

export async function removeSandboxDirs(cwd: string): Promise<void> {
  await rm(sandboxDirs(cwd).root, { recursive: true, force: true });
}

const real = (p: string): string | null => {
  try {
    return realpathSync(p);
  } catch {
    return null;
  }
};

/** What git in a worktree reads from its clone's git folder, besides the worktree's own entry there. */
const CLONE_GIT = ['HEAD', 'config', 'objects', 'refs', 'packed-refs', 'info', 'shallow'];

/**
 * A git config with a credential in it: a remote address that carries a password or a token, an
 * `extraheader`, a key named like a password, or a value shaped like a known key.
 */
export function configHoldsCredential(text: string): boolean {
  return (
    /:\/\/[^/\s:@]+:[^/\s@]+@/.test(text) ||
    /https?:\/\/[^/\s:@]{20,}@/.test(text) ||
    /^\s*extraheader\s*=/im.test(text) ||
    /^\s*\w*(password|passwd|smtppass|token|secret)\s*=\s*\S/im.test(text) ||
    redactSecrets(text, { code: true }) !== text
  );
}

/** The git config at `file` when a command must not read it, else nothing. One that cannot be read here is closed too. */
function closedConfig(file: string): string[] {
  try {
    if (statSync(file).size > 1024 * 1024) return [file];
    return configHoldsCredential(readFileSync(file, 'utf8')) ? [file] : [];
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'ENOENT' ? [] : [file];
  }
}

/**
 * What a command in the worktree `cwd` reads from its clone's git folder `gitDir`: the objects, the
 * refs, the config and this worktree's own entry. Not the rest: the other worktrees, the reflogs,
 * `FETCH_HEAD` (it records the addresses fetched from), submodule clones under `modules`, or any
 * file a tool left there. Setup runs with network, and what it can read it can send.
 */
export function cloneGitReads(cwd: string, gitDir: string): string[] {
  const common = real(gitDir);
  if (!common) return [];
  const reads = CLONE_GIT.map((name) => join(common, name));
  try {
    // A worktree's `.git` is a file that names its entry in the clone: `gitdir: <clone>/.git/worktrees/<name>`.
    const link = /^gitdir: (.+)$/m.exec(readFileSync(join(cwd, '.git'), 'utf8'))?.[1];
    const entry = link ? real(link.trim()) : null;
    if (entry?.startsWith(`${join(common, 'worktrees')}/`)) reads.push(entry);
  } catch {
    // No link: git will not work in the command, and nothing more is opened.
  }
  return reads;
}

export interface SandboxedCommand {
  file: string;
  args: string[];
  env: NodeJS.ProcessEnv;
}

/**
 * `command` as a sandboxed process: what to start, with which arguments and environment.
 * `base` is Brian's environment for subprocesses (PATH resolved, git overrides set); `gitDir` is the
 * clone's git folder when the checkout is a worktree of it.
 */
export function sandboxedCommand(o: {
  cwd: string;
  command: string;
  base: NodeJS.ProcessEnv;
  network?: boolean;
  gitDir?: string | null;
  home?: string;
}): SandboxedCommand {
  if (!existsSync(SANDBOX_EXEC)) throw new Error(`${SANDBOX_EXEC} is missing, so Brian cannot run repository commands in a sandbox and does not run them`);
  const cwd = real(o.cwd);
  if (!cwd) throw new Error(`${o.cwd} does not exist`);
  const userHome = o.home ?? homedir();
  const dirs = ensureSandboxDirs(o.cwd);
  const clean = envForUntrustedCode(o.base);
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(clean)) {
    // Without outbound network a proxy is no use, and the command is not told about one that runs on this Mac.
    if (!o.network && PROXY_VARS.test(k)) continue;
    env[k] = v;
  }
  const tools = toolchainDirs(env.PATH ?? '', userHome);
  const read = new Set<string>();
  const add = (p: string | null | undefined) => {
    const r = p ? real(p) : null;
    if (r) read.add(r);
  };
  tools.read.forEach(add);
  // Not through `add`: `packed-refs` and `shallow` may not exist yet, and git has to be able to read them when they do.
  if (o.gitDir) for (const p of cloneGitReads(cwd, o.gitDir)) read.add(p);
  const gitConfig = join(real(o.gitDir ?? '') ?? join(cwd, '.git'), 'config');
  const onPath = new Set((env.PATH ?? '').split(':'));
  for (const m of MANAGERS) {
    const dir = join(userHome, m.dir);
    if (!onPath.has(join(userHome, m.onPath)) || !existsSync(dir)) continue;
    env[m.env] ??= dir;
    add(dir);
  }
  Object.assign(env, { HOME: dirs.home, TMPDIR: dirs.tmp, CI: '1' });
  const profile = sandboxProfile({
    read: [...read],
    write: [cwd, dirs.home, dirs.tmp],
    protect: [join(cwd, '.git')],
    // A credential in the repository's git config is not the command's to read. Git in the command then fails.
    deny: [...tools.deny.map((f) => real(f) ?? f), ...closedConfig(gitConfig)],
    network: !!o.network,
  });
  return { file: SANDBOX_EXEC, args: ['-p', profile, '/bin/sh', '-c', o.command], env };
}
