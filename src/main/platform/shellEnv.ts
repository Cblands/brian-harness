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

/** Variable names that hold a credential, or a handle to one (the ssh agent's socket signs with your keys). */
const CREDENTIAL_NAME = /TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|API_?KEY|(^|_)KEY(_|$)|AUTH|_PAT$|^SSH_AGENT_PID$/i;

/**
 * The same environment without credentials, for code Brian did not write: an agent working in a
 * checkout of someone's branch, and a repository's setup, test and lint commands. A variable goes
 * when its name says it is a credential (`GH_TOKEN`, `NPM_TOKEN`, `AWS_SECRET_ACCESS_KEY`,
 * `SSH_AUTH_SOCK`) or its value has the shape of a known key. Brian's own git settings
 * (`GIT_CONFIG_KEY_n`) and the proxy variables stay. Brian's own `gh`, `git` and `aws` calls do not use this.
 */
export function withoutCredentials(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(env)) {
    if (value === undefined) continue;
    // Kept whatever they hold: Brian's git settings, and the proxy the tools need to reach the network at all.
    const kept = name.startsWith('GIT_CONFIG_') || /^(https?|all|no)_proxy$/i.test(name);
    if (!kept && (CREDENTIAL_NAME.test(name) || redactSecrets(value, { code: true }) !== value)) continue;
    out[name] = value;
  }
  return out;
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
