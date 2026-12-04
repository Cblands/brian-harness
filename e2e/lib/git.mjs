import { execFileSync } from 'node:child_process';

/** Runs git in `cwd` with a fixed identity and default branch, so the local repositories do not depend on the machine's git configuration. */
export const gitc = (cwd, ...a) =>
  execFileSync('git', ['-c', 'user.name=Smoke', '-c', 'user.email=smoke@example.com', '-c', 'init.defaultBranch=main', ...a], { cwd, encoding: 'utf8' });
