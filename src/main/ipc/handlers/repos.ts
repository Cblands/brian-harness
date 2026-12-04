import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join as joinPath } from 'node:path';
import type { CodeRepo, RepoInfo } from '@shared/pipelines';
import type { reposRequests } from '@shared/ipc/repos';
import { githubFiles, localFiles, suggestCommands } from '../../code/repoCommands';
import { detectCheckout, isCheckoutOf } from '../../code/repoDetect';
import { readGitHubSettings } from '../../github/monitor';
import { ensureRepoClone } from '../../github/workspace';
import type { AreaHandlers, HandlerDeps } from './deps';

export function reposHandlers(d: HandlerDeps) {
  const { repos } = d;
  const repoInfo = (r: CodeRepo): RepoInfo => {
    const clonePath = joinPath(d.ctx.userDataDir, 'repos', ...r.slug.split('/'));
    return { ...r, clonePath, cloned: existsSync(joinPath(clonePath, '.git')) };
  };

  return {
    'repos:list': () => repos.codeRepos.list().map(repoInfo),
    'repos:add': async (r) => {
      const path = await d.ctx.shellPath();
      const defaultBranch = await d.gh.defaultBranch(r.slug).catch(() => null);
      const localPath = await detectCheckout(r.slug, homedir(), path).catch(() => null);
      d.repoDiscovery.undismiss(r.slug);
      return repoInfo(repos.codeRepos.create({ slug: r.slug, defaultBranch, localPath }));
    },
    'repos:update': (r) => repoInfo(repos.codeRepos.update(r.id, r.patch)),
    // Removed repos are remembered so automatic adding doesn't bring them back.
    'repos:delete': (r) => {
      const repo = repos.codeRepos.get(r.id);
      repos.codeRepos.delete(r.id);
      if (repo) d.repoDiscovery.dismiss(repo.slug);
    },
    'repos:discovery': () => d.repoDiscovery.info(),
    'repos:setDiscovery': (r) => {
      d.repoDiscovery.setEnabled(r.enabled);
      return d.repoDiscovery.info();
    },
    'repos:discoverNow': async () => {
      const prRepos = [...new Set(repos.prs.listOpen().map((p) => p.repo))];
      const fromPrs = await d.repoDiscovery.fromPrs(prRepos);
      const fromTeams = await d.repoDiscovery.fromTeams(readGitHubSettings(repos).teams, true);
      return { added: fromPrs.length + fromTeams.length };
    },
    'repos:scanClones': async () => {
      const r = await d.repoDiscovery.scanClones();
      return { added: r.added.length, linked: r.linked.length };
    },
    'repos:undismiss': (r) => {
      d.repoDiscovery.undismiss(r.slug);
      return d.repoDiscovery.info();
    },
    'repos:suggestCommands': async (r) => {
      const repo = repos.codeRepos.get(r.id);
      if (!repo) throw new Error('Unknown repo');
      return suggestCommands(repo.localPath ? localFiles(repo.localPath) : githubFiles(d.gh, repo.slug));
    },
    'repos:pickCheckout': async (r) => {
      const repo = repos.codeRepos.get(r.id);
      if (!repo) throw new Error('Unknown repo');
      const dir = await d.pickFolder();
      if (!dir) return null;
      if (!(await isCheckoutOf(dir, repo.slug, await d.ctx.shellPath())))
        throw new Error(`${dir} is not a clone of ${repo.slug} (its origin remote points elsewhere)`);
      return repoInfo(repos.codeRepos.update(repo.id, { localPath: dir }));
    },
    'repos:detect': async (r) => {
      const repo = repos.codeRepos.get(r.id);
      if (!repo) throw new Error('Unknown repo');
      const found = await detectCheckout(repo.slug, homedir(), await d.ctx.shellPath());
      if (!found) throw new Error(`No clone of ${repo.slug} found in the usual places under your home folder; choose one, or let Brian make its own`);
      return repoInfo(repos.codeRepos.update(repo.id, { localPath: found }));
    },
    'repos:clone': async (r) => {
      const repo = repos.codeRepos.get(r.id);
      if (!repo) throw new Error('Unknown repo');
      await ensureRepoClone({ repos, gh: d.gh, userDataDir: d.ctx.userDataDir, shellPath: d.ctx.shellPath }, repo.slug, () => {});
      return repoInfo(repos.codeRepos.get(repo.id)!);
    },
  } satisfies AreaHandlers<typeof reposRequests>;
}
