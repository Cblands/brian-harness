import { execFile } from 'node:child_process';
import { access, constants } from 'node:fs/promises';
import { delimiter, join } from 'node:path';
import { redactSecrets } from '@shared/redact';

const FALLBACK_DIRS = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin'];

let resolvedPath: Promise<string> | null = null;

/**
 * Apps launched from Finder get a minimal PATH, so `claude`/`codex` (Homebrew, nvm) are
 * invisible. Ask the user's login shell once for its PATH and merge it with ours. The promise is
 * kept, not the answer: several services ask during startup, before the shell has replied, and a
 * login shell that runs the user's profile is slow to start.
 */
export function resolveShellPath(): Promise<string> {
  return (resolvedPath ??= askShell());
}

async function askShell(): Promise<string> {
  const shell = process.env.SHELL || '/bin/zsh';
  const fromShell = await new Promise<string>((resolve) => {
    execFile(shell, ['-ilc', 'printf "__PATH__%s__PATH__" "$PATH"'], { timeout: 5000 }, (err, stdout) => {
      const m = !err && /__PATH__(.*)__PATH__/.exec(stdout);
      resolve(m ? m[1]! : '');
    });
  });
  const parts = [...fromShell.split(delimiter), ...(process.env.PATH ?? '').split(delimiter), ...FALLBACK_DIRS].filter(Boolean);
  return [...new Set(parts)].join(delimiter);
}

export async function which(command: string, path: string): Promise<string | null> {
  for (const dir of path.split(delimiter)) {
    const candidate = join(dir, command);
    try {
      await access(candidate, constants.X_OK);
      return candidate;
    } catch {
      /* keep looking */
    }
  }
  return null;
}

/**
 * Git settings forced onto every subprocess. A checkout of someone else's branch must not be able
 * to run code: with a relative `core.hooksPath` (Husky sets one) git takes its hooks from the
 * worktree it is run in, which is the branch's own content. Nor may it send git anywhere: a branch
 * names its submodules and their addresses in `.gitmodules`, so no checkout or fetch follows them,
 * and a submodule is never cloned from a path on this Mac (`user`: only a path the caller named).
 */
const GIT_OVERRIDES: readonly (readonly [string, string])[] = [
  ['core.hooksPath', '/dev/null'],
  ['core.fsmonitor', 'false'],
  ['submodule.recurse', 'false'],
  ['fetch.recurseSubmodules', 'false'],
  ['protocol.file.allow', 'user'],
];

/**
 * For git started by code Brian did not write: no global and no system configuration at all, and
 * Git LFS downloads nothing. Brian's own git gets a filtered copy of the global configuration
 * instead (platform/gitConfig.ts); an agent or a test command commits and pushes nothing, so it
 * needs none of it.
 */
const NO_GIT_CONFIG = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_LFS_SKIP_SMUDGE: '1' } as const;

/**
 * Environment for CLI subprocesses: our env with the resolved PATH, minus variables that
 * would silently switch a subscription CLI onto API billing or confuse nested sessions, plus the
 * git overrides. Those travel as GIT_CONFIG_* variables, so they also reach the git that gh, an
 * agent or a test command starts; they come after any the user's own environment already holds.
 */
export function cliBaseEnv(path: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined) continue;
    if (k.startsWith('ANTHROPIC_') || k.startsWith('CLAUDE_CODE_') || k === 'CLAUDECODE' || k === 'CLAUDE_CONFIG_DIR') continue;
    if (k.startsWith('OPENAI_') || k === 'CODEX_HOME') continue;
    if (k.startsWith('ELECTRON_')) continue;
    env[k] = v;
  }
  env.PATH = path;
  const first = Number(env.GIT_CONFIG_COUNT) || 0;
  GIT_OVERRIDES.forEach(([key, value], i) => {
    env[`GIT_CONFIG_KEY_${first + i}`] = key;
    env[`GIT_CONFIG_VALUE_${first + i}`] = value;
  });
  env.GIT_CONFIG_COUNT = String(first + GIT_OVERRIDES.length);
  return env;
}

/**
 * The variables code Brian did not write is started with, by name. Everything else in Brian's
 * environment stays behind. They are what a build or a test run needs to find its tools and behave
 * as it does in a terminal: where things are, the locale, the certificates to trust, the proxy,
 * and the folders of the version managers.
 */
const PASSED_ON: ReadonlySet<string> = new Set([
  ...['PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'TMPDIR', 'PWD', 'SHLVL'],
  ...['LANG', 'LANGUAGE', 'TZ', 'TERM', 'COLORTERM', 'COLUMNS', 'LINES', 'NO_COLOR', 'FORCE_COLOR', 'CI', '__CF_USER_TEXT_ENCODING'],
  ...['NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'SSL_CERT_DIR', 'REQUESTS_CA_BUNDLE', 'CURL_CA_BUNDLE'],
  ...['NVM_DIR', 'NVM_BIN', 'NVM_INC', 'VOLTA_HOME', 'PYENV_ROOT', 'RBENV_ROOT', 'ASDF_DIR', 'ASDF_DATA_DIR', 'RUSTUP_HOME', 'CARGO_HOME'],
  ...['GOPATH', 'GOROOT', 'GOBIN', 'JAVA_HOME', 'PNPM_HOME', 'BUN_INSTALL', 'COREPACK_HOME', 'DEVELOPER_DIR', 'SDKROOT'],
  ...['HOMEBREW_PREFIX', 'HOMEBREW_CELLAR', 'HOMEBREW_REPOSITORY'],
  // Set by Brian for the run itself: the command-line tool's own folder for this account, and no self-update.
  ...['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'DISABLE_AUTOUPDATER'],
]);
/** Passed on by pattern: the locale settings, Brian's git settings (`GIT_CONFIG_KEY_n`), and the proxy the tools need to reach the network at all. */
const PASSED_ON_PATTERN = /^(LC_[A-Z]+|GIT_CONFIG_(COUNT|KEY_\d+|VALUE_\d+)|(https?|all|no)_proxy)$/i;

/**
 * The environment for code Brian did not write: an agent working in a checkout of someone's
 * branch, and a repository's setup, test and lint commands. Only the variables named above are
 * passed on, so a token, a database address or anything else that happens to be in Brian's
 * environment is not there for a test script to read, whatever it is called. A listed variable
 * whose value has the shape of a known key is dropped too. Brian's own `gh`, `git` and `aws`
 * calls do not use this.
 *
 * A command that needs another variable can set it itself (`DATABASE_URL=... npm test`); the
 * command is the user's own text.
 */
export function envForUntrustedCode(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(env)) {
    if (value === undefined) continue;
    if (!PASSED_ON.has(name) && !PASSED_ON_PATTERN.test(name)) continue;
    // Brian's git settings and the proxy are kept whatever they hold: git fails on a missing value, and the tools need the proxy.
    const asIs = /^GIT_CONFIG_/.test(name) || /_proxy$/i.test(name);
    if (!asIs && redactSecrets(value, { code: true }) !== value) continue;
    out[name] = value;
  }
  return Object.assign(out, NO_GIT_CONFIG);
}

/**
 * The same environment with 127.0.0.1 exempt from any proxy it names. A command-line tool that honours
 * `HTTP_PROXY` would otherwise send its calls to Brian's own MCP server, which listens on this Mac only,
 * to the proxy.
 */
export function directLoopback(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out = { ...env };
  for (const name of ['NO_PROXY', 'no_proxy']) {
    const hosts = (out[name] ?? '').split(',').map((h) => h.trim());
    if (hosts.includes('*')) continue;
    out[name] = [...hosts.filter((h) => h && h !== '127.0.0.1'), '127.0.0.1'].join(',');
  }
  return out;
}
