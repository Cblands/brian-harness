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
 * Environment for CLI subprocesses: our env with the resolved PATH, minus variables that
 * would silently switch a subscription CLI onto API billing or confuse nested sessions.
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
  return env;
}
