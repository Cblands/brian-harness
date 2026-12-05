import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * The git configuration Brian's own git runs with.
 *
 * Git reads the user's global configuration for every command, and Brian runs git in checkouts of
 * other people's branches. Much of what a global configuration can hold acts on a checkout's
 * content: a filter or a diff or merge driver that a branch's `.gitattributes` can select, a
 * setting that makes checkouts and fetches follow submodules to addresses the branch names, a
 * template folder, a pager, an alias. None of it is the branch's own, and all of it runs with
 * whatever the branch put in the working tree.
 *
 * So Brian's git does not read the user's global or system configuration. It reads a file Brian
 * writes, with the settings from the global configuration that fetching, committing and pushing as
 * the user need, and no others: who the user is, how commits are signed, how the network is
 * reached, and Git LFS (whose downloads are off, see `GIT_ISOLATION`).
 */

/** The global settings that are carried over, as patterns over git's lower-case key names. */
const CARRIED: readonly RegExp[] = [
  /^user\.(name|email|signingkey|useconfigonly)$/,
  /^(commit|tag)\.gpgsign$/,
  /^gpg\.(format|program|minimumtrustlevel)$/,
  /^gpg\.(ssh|x509|openpgp)\.(program|allowedsignersfile|defaultkeycommand)$/,
  /^https?\./,
  /^url\..+\.(insteadof|pushinsteadof)$/,
  /^core\.(sshcommand|excludesfile|attributesfile|autocrlf|eol|safecrlf|precomposeunicode)$/,
  /^ssh\.variant$/,
  /^safe\.directory$/,
  /^filter\.lfs\.(clean|smudge|process|required)$/,
];

/** Set next to the file for every git Brian runs: no system configuration, and Git LFS downloads nothing on checkout. */
export const GIT_ISOLATION = { GIT_CONFIG_NOSYSTEM: '1', GIT_LFS_SKIP_SMUDGE: '1' } as const;

export type ConfigEntry = readonly [key: string, value: string];

/** The entries of `git config --list --show-scope -z` that come from the global configuration. */
export function globalEntries(listing: string): ConfigEntry[] {
  const fields = listing.split('\0');
  const out: ConfigEntry[] = [];
  for (let i = 0; i + 1 < fields.length; i += 2) {
    if (fields[i] !== 'global') continue;
    // A key and its value are one field, split by the first line break. A key with no value is a true boolean.
    const [key, ...value] = fields[i + 1]!.split('\n');
    if (key) out.push([key, value.length ? value.join('\n') : 'true']);
  }
  return out;
}

const quoted = (value: string) => `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n').replace(/\t/g, '\\t')}"`;

/** The carried entries as a git config file. Entries keep their order: a key given twice is a list. */
export function isolatedConfig(entries: readonly ConfigEntry[]): string {
  const lines = ['# Written by Brian from your global git configuration. Changes here are overwritten.'];
  for (const [key, value] of entries) {
    const first = key.indexOf('.');
    const last = key.lastIndexOf('.');
    if (first <= 0 || last === key.length - 1) continue;
    const section = key.slice(0, first);
    const name = key.slice(last + 1);
    if (!CARRIED.some((re) => re.test(key.toLowerCase()))) continue;
    if (!/^[a-z][a-z0-9-]*$/i.test(section) || !/^[a-z][a-z0-9-]*$/i.test(name) || /[\0\r]/.test(key + value)) continue;
    const sub =
      first === last
        ? ''
        : ` "${key
            .slice(first + 1, last)
            .replace(/\\/g, '\\\\')
            .replace(/"/g, '\\"')}"`;
    if (sub.includes('\n')) continue;
    lines.push(`[${section}${sub}]`, `\t${name} = ${quoted(value)}`);
  }
  return `${lines.join('\n')}\n`;
}

let configDir = join(tmpdir(), `brian-git-${process.getuid?.() ?? 0}`);

/** Where the files are written: Brian's data folder in the app, a temporary folder until that is set. */
export function setGitConfigDir(dir: string): void {
  configDir = dir;
  cache.clear();
}

/** How long one folder's answer is used. The user's configuration rarely changes, and reading it is one more git process. */
const FRESH_MS = 5 * 60_000;
const cache = new Map<string, { at: number; file: Promise<string> }>();

function readGlobal(cwd: string, path: string): Promise<string> {
  return new Promise((resolve) => {
    // Asked in `cwd`, so that a conditional include (`includeIf "gitdir:~/work/"`) applies as it does for the user there.
    execFile(
      'git',
      ['config', '--list', '--includes', '--show-scope', '-z'],
      { cwd, env: { ...process.env, PATH: path, GIT_TERMINAL_PROMPT: '0' }, timeout: 15_000, maxBuffer: 16 * 1024 * 1024 },
      (err, stdout) => resolve(err ? '' : stdout),
    );
  });
}

async function writeFor(cwd: string, path: string): Promise<string> {
  const text = isolatedConfig(globalEntries(await readGlobal(cwd, path)));
  mkdirSync(configDir, { recursive: true, mode: 0o700 });
  const file = join(configDir, `${createHash('sha256').update(text).digest('hex').slice(0, 16)}.gitconfig`);
  if (!existsSync(file)) writeFileSync(file, text, { mode: 0o600 });
  return file;
}

/** The file to name in `GIT_CONFIG_GLOBAL` for git run in `cwd`. */
export function isolatedGitConfigFile(cwd: string, path: string, now = Date.now()): Promise<string> {
  const hit = cache.get(cwd);
  if (hit && now - hit.at < FRESH_MS) return hit.file;
  const file = writeFor(cwd, path);
  if (cache.size > 500) cache.clear();
  cache.set(cwd, { at: now, file });
  // A failed write is not kept: the next call tries again.
  file.catch(() => cache.delete(cwd));
  return file;
}
