import { lstat, readFile, realpath } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { git } from '../platform/git';

/**
 * Brian's own git calls in a checkout that an agent or a test run has written to. They run outside
 * any sandbox, and git runs programs named in a repository's settings (a filter, a signing program),
 * so none of them may read settings that the run could have written.
 *
 * There are two ways a run could bring settings of its own. It could repoint the checkout's `.git`
 * link at a folder it made (`assertWorktreeLink`). Or it could make a second repository inside the
 * checkout: where the branch has a submodule, `git status`, `git diff` and `git add` go into that
 * folder and use its `.git/config`, filters included. A `.gitmodules` on the branch can ask for that
 * even when Brian's settings say otherwise, so the calls here use forms that never go in, and refuse
 * a checkout that holds such a folder.
 */

/** On the command line this wins over the branch's `.gitmodules`; as a setting it does not. */
const NO_SUBMODULES = '--ignore-submodules=all';

/** The folder that holds a checkout's repository: `.git` itself, or for a linked worktree the clone's. */
async function commonGitDir(checkout: string): Promise<string | null> {
  const link = join(checkout, '.git');
  const st = await lstat(link).catch(() => null);
  if (st?.isDirectory()) return realpath(link);
  if (!st?.isFile()) return null;
  const named = /^gitdir: (.+?)\n?$/.exec(await readFile(link, 'utf8'))?.[1];
  const dir = named ? await realpath(resolve(checkout, named)).catch(() => null) : null;
  if (!dir) return null;
  const common = (await readFile(join(dir, 'commondir'), 'utf8').catch(() => '')).trim();
  return common ? realpath(resolve(dir, common)).catch(() => null) : dir;
}

/**
 * A worktree's `.git` is a one-line file that names its folder inside the clone. Whatever wrote to
 * the checkout must not be able to point git somewhere else, so the link must still be a plain file
 * and name `worktrees/<name>` inside a clone Brian made the worktree from: one of its own clones
 * (`clonesDir`) or one of the user's mapped checkouts. A run can write neither.
 */
export async function assertWorktreeLink(cwd: string, clones: { clonesDir: string; mapped: string[] }): Promise<void> {
  const refuse = () => new Error(`${cwd} is not a worktree Brian made any more (its .git entry was changed), so git is not run in it`);
  const link = join(cwd, '.git');
  const st = await lstat(link).catch(() => null);
  if (!st?.isFile()) throw refuse();
  const named = /^gitdir: (.+?)\n?$/.exec(await readFile(link, 'utf8'))?.[1];
  const dir = named ? await realpath(resolve(cwd, named)).catch(() => null) : null;
  if (!dir) throw refuse();
  const worktrees = dirname(dir);
  const common = dirname(worktrees);
  if (worktrees !== join(common, 'worktrees')) throw refuse();
  const own = await realpath(clones.clonesDir).catch(() => null);
  if (own && common.startsWith(own + sep)) return;
  for (const checkout of clones.mapped) if ((await commonGitDir(checkout).catch(() => null)) === common) return;
  throw refuse();
}

/** The paths the index holds as links to other repositories (submodules). Reads the index only. */
async function gitlinks(cwd: string, path: string): Promise<string[]> {
  const out = (await git(cwd, ['ls-files', '--stage', '-z'], { path })).stdout;
  return out
    .split('\0')
    .filter((e) => e.startsWith('160000 '))
    .map((e) => e.slice(e.indexOf('\t') + 1));
}

const nested = (paths: string[]) =>
  new Error(
    `A git repository of its own appeared inside the checkout (${paths.slice(0, 5).join(', ')}). Brian runs git only over the checkout it made, so nothing was committed.`,
  );

/**
 * `git status --porcelain` for the checkout, without looking inside any submodule folder. Refuses a
 * checkout that holds a repository of its own: a submodule's folder with a `.git` in it (a fresh
 * worktree's are empty), or an untracked folder that is a repository, which git lists as `folder/`.
 */
export async function worktreeStatus(cwd: string, path: string): Promise<string> {
  const out = (await git(cwd, ['status', '--porcelain', '--untracked-files=all', NO_SUBMODULES], { path })).stdout;
  const found: string[] = [];
  for (const p of await gitlinks(cwd, path)) if (await lstat(join(cwd, p, '.git')).catch(() => null)) found.push(p);
  for (const line of out.split('\n')) if (line.startsWith('?? ') && /\/"?$/.test(line)) found.push(line.slice(3));
  if (found.length) throw nested(found);
  return out;
}

/** One file's uncommitted change against the last commit, as text. */
export async function worktreeDiff(cwd: string, file: string, flags: string[], path: string): Promise<string> {
  return (await git(cwd, ['diff', ...flags, NO_SUBMODULES, 'HEAD', '--', file], { path })).stdout;
}

/**
 * Stages every change in the checkout except submodule links, which no run of Brian's has a reason
 * to move and which are the one thing `git add` goes into another repository for.
 */
export async function stageAll(cwd: string, path: string): Promise<void> {
  await worktreeStatus(cwd, path);
  const before = await gitlinks(cwd, path);
  await git(cwd, ['add', '-A', '--', '.', ...before.map((p) => `:(exclude,literal)${p}`)], { path });
  const added = (await gitlinks(cwd, path)).filter((p) => !before.includes(p));
  if (added.length) throw nested(added);
}
