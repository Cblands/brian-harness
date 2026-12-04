import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { Repos } from '../db/repos/index';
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
