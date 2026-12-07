import { readdirSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { SECRET_HOME_DIRS } from '../code/agentPermissions';

/**
 * What a Codex run's commands may read and write.
 *
 * Codex's `read-only` and `workspace-write` sandbox modes only limit writes: a command in either can
 * read any file the user can, `~/.aws/credentials` included. A permission profile lists what may be
 * read instead, and everything else is closed. Brian passes one on every run: the system folders the
 * tools live in, the run's own folders, and nothing else under the home folder. Network access stays
 * off, which is the profile's default.
 *
 * The profile replaces `sandbox_mode`; Codex refuses to combine the two.
 */

const PROFILE = 'brian';

/**
 * Where tools are installed and what they load at start (git and the Xcode tools, Homebrew, the system's
 * OpenSSL settings). `:minimal` alone is too little: git and node both fail under it.
 */
const SYSTEM_DIRS = ['/System', '/Library', '/usr', '/opt', '/Applications'];

/** Credential files inside a toolchain folder that toolchainDirs opens. */
const TOOLCHAIN_SECRETS = ['.cargo/credentials.toml', '.cargo/credentials'];

/** TOML string literal (JSON string escapes are valid TOML basic-string escapes). */
export const toml = (s: string) => JSON.stringify(s);

export interface CodexSandbox {
  /** Folders commands may read. */
  read: string[];
  /** Folders commands may also write. With any, the temporary folders are writable too (builds and tests need them); with none, `/tmp` is closed. */
  write?: string[];
  /** Files and folders closed even inside a readable folder. */
  deny?: string[];
}

export function codexSandboxArgs(s: CodexSandbox): string[] {
  // Later entries win for the same path, in Codex's own order: deny over write over read.
  const access = new Map<string, 'read' | 'write' | 'deny'>([[':minimal', 'read']]);
  for (const d of [...SYSTEM_DIRS, ...s.read]) access.set(d, 'read');
  if (s.write?.length) for (const d of [':tmpdir', ':slash_tmp', ...s.write]) access.set(d, 'write');
  // `:minimal` leaves `/tmp` open, for writing too (seen with Codex 0.174). A run that writes nothing does not
  // get it: other programs keep files there, and so do the sandboxes of repository commands. A folder of the
  // run's own under `/tmp` stays readable, the longer path wins.
  else access.set(':slash_tmp', 'deny');
  for (const d of s.deny ?? []) access.set(d, 'deny');
  const table = [...access].map(([path, a]) => `${toml(path)} = "${a}"`).join(', ');
  return ['-c', `default_permissions="${PROFILE}"`, '-c', `permissions.${PROFILE}.filesystem={ ${table} }`];
}

/**
 * `~/.local` is not one tool's folder: `~/.local/share` and `~/.local/state` are where many programs
 * keep their data, shell history and tokens among it. So `~/.local/bin` on PATH opens itself, the
 * libraries next to it, and the folder of each tool its entries link to: `~/.local/share/<tool>`
 * (uv), or a folder of the tool's own such as `~/.local/pipx`.
 */
function sharedBin(bin: string, local: string): string[] {
  const dirs = new Set([bin, join(local, 'lib')]);
  let names: string[];
  try {
    names = readdirSync(bin).slice(0, 500);
  } catch {
    return [...dirs];
  }
  for (const name of names) {
    let parts: string[];
    try {
      const rel = relative(local, realpathSync(join(bin, name)));
      if (rel.startsWith('..')) continue;
      parts = rel.split('/');
    } catch {
      continue; // A dangling link is no tool.
    }
    const [top, tool] = parts as [string, string?];
    if (top === 'share') {
      // A file directly in share belongs to no tool.
      if (tool && parts.length > 2) dirs.add(join(local, 'share', tool));
    } else if (tool && !['bin', 'lib', 'state'].includes(top)) dirs.add(join(local, top));
  }
  return [...dirs];
}

/**
 * The folders under the home folder that hold the tools on PATH (a Node from nvm, cargo, pyenv), for runs
 * that build and test. `<x>/bin` and `<x>/shims` open `<x>`, because a tool loads its libraries from
 * there, except where `<x>` is shared by many programs (see `sharedBin`). An entry that is the home
 * folder itself, or is inside or above a credentials folder, stays closed. `deny` closes the credential
 * files a toolchain keeps next to its tools.
 */
export function toolchainDirs(path: string, home = homedir()): { read: string[]; deny: string[] } {
  const read = new Set<string>();
  const local = join(home, '.local');
  for (const entry of path.split(':')) {
    if (!entry.startsWith('/')) continue;
    const e = resolve(entry);
    if (dirname(e) === local) {
      if (basename(e) === 'bin') for (const d of sharedBin(e, local)) read.add(d);
      continue;
    }
    const dir = ['bin', 'shims'].includes(basename(e)) && dirname(e) !== home ? dirname(e) : e;
    const rel = relative(home, dir);
    if (!rel || rel.startsWith('..')) continue;
    if (SECRET_HOME_DIRS.some((s) => rel === s || rel.startsWith(`${s}/`) || s.startsWith(`${rel}/`))) continue;
    read.add(dir);
  }
  const deny = TOOLCHAIN_SECRETS.map((f) => join(home, f)).filter((f) => [...read].some((d) => f.startsWith(`${d}/`)));
  return { read: [...read], deny };
}

/**
 * Git settings for the commands Codex runs. Codex may drop environment variables whose names contain
 * KEY, and Brian's own git settings travel in `GIT_CONFIG_KEY_n`, so they are set again here. The
 * user's `~/.gitconfig` is outside what the sandbox reads and git stops when it cannot open it, so git
 * is pointed at no global file.
 */
export function codexGitEnvArgs(env: NodeJS.ProcessEnv): string[] {
  const set = Object.entries({ ...env, GIT_CONFIG_GLOBAL: '/dev/null' })
    .filter(([k, v]) => k.startsWith('GIT_CONFIG_') && v !== undefined)
    .map(([k, v]) => `${k} = ${toml(v!)}`);
  return ['-c', `shell_environment_policy.set={ ${set.join(', ')} }`];
}
