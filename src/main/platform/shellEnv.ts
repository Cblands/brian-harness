import { execFile } from 'node:child_process';
import { delimiter } from 'node:path';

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
