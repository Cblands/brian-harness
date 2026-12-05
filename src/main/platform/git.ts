import { execFile } from 'node:child_process';
import { GIT_ISOLATION, isolatedGitConfigFile } from './gitConfig';
import { cliBaseEnv } from './shellEnv';

export interface GitResult {
  code: number;
  stdout: string;
  stderr: string;
}

/**
 * Runs git non-interactively. HTTPS auth goes through `gh auth git-credential`, so fetch and
 * push use the same GitHub login as the rest of Brian regardless of the user's git setup
 * (SSH remotes keep using the user's keys). Hooks never run: the environment turns them off
 * (see cliBaseEnv). The user's global configuration is not read as it is: git gets the part of it
 * that fetching, committing and pushing need (see gitConfig.ts), and no system configuration.
 */
export async function git(cwd: string, args: string[], opts: { path: string; timeoutMs?: number; allowFail?: boolean }): Promise<GitResult> {
  const env = {
    ...cliBaseEnv(opts.path),
    ...GIT_ISOLATION,
    GIT_CONFIG_GLOBAL: await isolatedGitConfigFile(cwd, opts.path),
    GIT_TERMINAL_PROMPT: '0',
    GIT_EDITOR: 'true',
    GIT_MERGE_AUTOEDIT: 'no',
  };
  const full = ['-c', 'credential.helper=', '-c', 'credential.helper=!gh auth git-credential', ...args];
  return new Promise((resolve, reject) => {
    execFile('git', full, { cwd, env, timeout: opts.timeoutMs ?? 300_000, maxBuffer: 100 * 1024 * 1024 }, (err, stdout, stderr) => {
      const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : 1) : 0;
      const res = { code, stdout, stderr };
      if (code !== 0 && !opts.allowFail) {
        reject(new Error(`git ${args.slice(0, 2).join(' ')} failed: ${(stderr || stdout || String(err)).trim().slice(0, 500)}`));
      } else resolve(res);
    });
  });
}

/** Conflict markers left in file content (start of line, standard git markers). */
export function hasConflictMarkers(text: string): boolean {
  return /^(<{7}|>{7})( |$)/m.test(text) || /^={7}$/m.test(text);
}
