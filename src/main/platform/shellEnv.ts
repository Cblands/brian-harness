import { execFile } from 'node:child_process';
import { access, constants } from 'node:fs/promises';
import { delimiter, join } from 'node:path';

const FALLBACK_DIRS = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin'];

let resolvedPath: string | null = null;

/**
 * Apps launched from Finder get a minimal PATH, so `claude`/`codex` (Homebrew, nvm) are
 * invisible. Ask the user's login shell once for its PATH and merge it with ours.
 */
export async function resolveShellPath(): Promise<string> {
  if (resolvedPath) return resolvedPath;
  const shell = process.env.SHELL || '/bin/zsh';
  const fromShell = await new Promise<string>((resolve) => {
    execFile(shell, ['-ilc', 'printf "__PATH__%s__PATH__" "$PATH"'], { timeout: 5000 }, (err, stdout) => {
      const m = !err && /__PATH__(.*)__PATH__/.exec(stdout);
      resolve(m ? m[1]! : '');
    });
  });
  const parts = [...fromShell.split(delimiter), ...(process.env.PATH ?? '').split(delimiter), ...FALLBACK_DIRS].filter(Boolean);
  resolvedPath = [...new Set(parts)].join(delimiter);
  return resolvedPath;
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
 * worktree it is run in, which is the branch's own content.
 */
const GIT_OVERRIDES: readonly (readonly [string, string])[] = [
  ['core.hooksPath', '/dev/null'],
  ['core.fsmonitor', 'false'],
];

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
