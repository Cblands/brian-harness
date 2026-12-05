import { existsSync } from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { PrRow } from '@shared/types';
import { removeSandboxDirs } from '../code/sandbox';
import type { Repos } from '../db/repos/index';
import { git } from '../platform/git';
import type { GhClient } from './client';
import { readGitHubSettings } from './monitor';

export interface WorkspaceDeps {
  repos: Repos;
  gh: Pick<GhClient, 'cloneRepo'>;
  userDataDir: string;
  shellPath(): Promise<string>;
}

/** Local clone for a repo: the user's mapped checkout, else Brian's own partial clone. */
export async function ensureRepoClone(d: WorkspaceDeps, repo: string, progress: (text: string) => void): Promise<string> {
  const mapped = readGitHubSettings(d.repos).localRepos[repo];
  if (mapped) {
    if (!existsSync(join(mapped, '.git'))) throw new Error(`${mapped} (mapped for ${repo}) is not a git checkout`);
    return mapped;
  }
  const dir = join(d.userDataDir, 'repos', ...repo.split('/'));
  if (!existsSync(join(dir, '.git'))) {
    progress(`Cloning ${repo} (first time only)`);
    await mkdir(join(dir, '..'), { recursive: true });
    await d.gh.cloneRepo(repo, dir);
  }
  return dir;
}

export interface PrCheckout {
  repoPath: string;
  worktree: string;
  /** The commit checked out (the PR head). */
  head: string;
  /** Where the PR branched from the base (for `git diff <mergeBase> HEAD`). */
  mergeBase: string | null;
}

/**
 * A detached, throwaway worktree at the PR's head (the user's checkout is never touched).
 * The head comes from GitHub's pull ref, so PRs from forks work; if that ref isn't there
 * (non-GitHub remotes, tests) the head branch is fetched by name.
 */
export async function checkoutPrHead(d: WorkspaceDeps, pr: PrRow, tag: string, progress: (text: string) => void): Promise<PrCheckout> {
  if (!pr.baseRef || !pr.headRef) throw new Error('PR branches unknown; refresh and try again');
  const path = await d.shellPath();
  const repoPath = await ensureRepoClone(d, pr.repo, progress);
  const local = `refs/brian/pr/${pr.number}`;
  progress(`Fetching the PR head and ${pr.baseRef}`);
  const baseSpec = `+refs/heads/${pr.baseRef}:refs/remotes/origin/${pr.baseRef}`;
  const viaPull = await git(repoPath, ['fetch', '--no-tags', 'origin', `+refs/pull/${pr.number}/head:${local}`, baseSpec], { path, allowFail: true });
  if (viaPull.code !== 0) {
    await git(repoPath, ['fetch', '--no-tags', 'origin', `+refs/heads/${pr.headRef}:${local}`, baseSpec], { path });
  }
  const head = (await git(repoPath, ['rev-parse', local], { path })).stdout.trim();
  const worktree = join(d.userDataDir, 'worktrees', `${pr.repo.replace('/', '__')}-${pr.number}-${tag}`);
  await mkdir(join(worktree, '..'), { recursive: true });
  progress('Checking out the PR head');
  await git(repoPath, ['worktree', 'add', '--detach', worktree, head], { path });
  const mb = await git(repoPath, ['merge-base', `origin/${pr.baseRef}`, head], { path, allowFail: true });
  return { repoPath, worktree, head, mergeBase: mb.code === 0 ? mb.stdout.trim() : null };
}

export async function removeWorktree(d: Pick<WorkspaceDeps, 'shellPath'>, repoPath: string | null, worktree: string | null): Promise<void> {
  if (!worktree) return;
  const path = await d.shellPath();
  if (repoPath) await git(repoPath, ['worktree', 'remove', '--force', worktree], { path, allowFail: true });
  await rm(worktree, { recursive: true, force: true });
  // The home and temporary folders of the commands that ran in it (code/sandbox.ts).
  await removeSandboxDirs(worktree).catch(() => {});
}
