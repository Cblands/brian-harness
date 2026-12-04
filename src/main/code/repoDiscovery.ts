import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { CodeRepo, RepoDiscoveryInfo, RepoSource } from '@shared/pipelines';
import type { Repos } from '../db/repos/index';
import type { GhClient } from '../github/client';
import { CLONE_ROOTS, detectCheckout } from './repoDetect';

const TEAM_CHECK_MS = 24 * 3_600_000;
/** Team repos nobody pushed to for this long aren't added. */
const TEAM_STALE_MS = 365 * 86_400_000;

export interface RepoDiscoveryDeps {
  repos: Repos;
  gh: Pick<GhClient, 'repoInfos' | 'teamRepos'>;
  shellPath(): Promise<string>;
  home: string;
  now?(): number;
  log?(line: string): void;
}

/** `owner/name` from a GitHub remote URL (https, ssh or scp form), or null. */
export function slugFromRemote(url: string): string | null {
  const m = /github\.com[:/]+([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?\/?$/.exec(url.trim());
  return m ? `${m[1]}/${m[2]}` : null;
}

/** The origin URL in a checkout's .git/config, read directly (no git process). */
export function originUrl(dir: string): string | null {
  const config = join(dir, '.git', 'config');
  try {
    if (!statSync(join(dir, '.git')).isDirectory()) return null;
    const text = readFileSync(config, 'utf8');
    const section = /\[remote "origin"\]([\s\S]*?)(?=\n\[|$)/.exec(text)?.[1] ?? '';
    return /^\s*url\s*=\s*(.+)$/m.exec(section)?.[1]?.trim() ?? null;
  } catch {
    return null;
  }
}

/**
 * Settings › Repos fills itself: repos with PRs in the PRs list,
 * the repos of the teams selected in Settings › GitHub (daily; not archived, pushed within a year),
 * and clones found under the home folder. Rows Brian adds are marked with their source; a repo you
 * remove is remembered and never added back. Nothing is cloned here, and no command is filled in.
 */
export class RepoDiscovery {
  private busy: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: RepoDiscoveryDeps) {}

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  enabled(): boolean {
    return this.deps.repos.settings.get('repos_auto') !== '0';
  }

  setEnabled(on: boolean): void {
    this.deps.repos.settings.set('repos_auto', on ? '1' : '0');
  }

  dismissed(): Set<string> {
    try {
      return new Set((JSON.parse(this.deps.repos.settings.get('repos_dismissed') || '[]') as string[]).map((s) => s.toLowerCase()));
    } catch {
      return new Set();
    }
  }

  /** Removing a repo (by hand or auto-added) keeps Brian from adding it again. */
  dismiss(slug: string): void {
    const d = this.dismissed();
    d.add(slug.toLowerCase());
    this.deps.repos.settings.set('repos_dismissed', JSON.stringify([...d].sort()));
  }

  undismiss(slug: string): void {
    const d = this.dismissed();
    d.delete(slug.toLowerCase());
    this.deps.repos.settings.set('repos_dismissed', JSON.stringify([...d].sort()));
  }

  /** One discovery at a time (polls can overlap a button press). */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.busy.then(fn, fn);
    this.busy = next.catch(() => {});
    return next;
  }

  /** Adds the repos that aren't known or dismissed, with their default branch and a found clone. */
  private async add(
    slugs: string[],
    source: Exclude<RepoSource, 'manual'>,
    opts: { known?: Map<string, { defaultBranch: string | null; archived: boolean }>; localPaths?: Map<string, string> } = {},
  ): Promise<CodeRepo[]> {
    const { repos } = this.deps;
    const dismissed = this.dismissed();
    const fresh = [...new Map(slugs.map((s) => [s.toLowerCase(), s])).values()].filter((s) => !dismissed.has(s.toLowerCase()) && !repos.codeRepos.bySlug(s));
    if (!fresh.length) return [];
    const info = opts.known ?? (await this.deps.gh.repoInfos(fresh));
    const path = await this.deps.shellPath();
    const added: CodeRepo[] = [];
    for (const slug of fresh) {
      const i = info.get(slug.toLowerCase());
      if (!i || i.archived) continue; // gone, invisible to this login, or archived
      if (repos.codeRepos.bySlug(slug)) continue;
      const localPath = opts.localPaths?.get(slug.toLowerCase()) ?? (await detectCheckout(slug, this.deps.home, path).catch(() => null));
      added.push(repos.codeRepos.create({ slug, defaultBranch: i.defaultBranch, localPath, source }));
    }
    if (added.length) this.deps.log?.(`Repos: added ${added.length} from ${source} (${added.map((r) => r.slug).join(', ')})`);
    return added;
  }

  /** After a PR poll: every repo with a PR in the list. */
  fromPrs(slugs: string[]): Promise<CodeRepo[]> {
    if (!this.enabled()) return Promise.resolve([]);
    return this.serial(() => this.add(slugs, 'prs'));
  }

  /** The selected teams' repos, at most once a day unless forced. */
  fromTeams(teams: string[], force = false): Promise<CodeRepo[]> {
    if (!this.enabled() || !teams.length) return Promise.resolve([]);
    const last = Number(this.deps.repos.settings.get('repos_team_checked_at') || 0);
    if (!force && this.now() - last < TEAM_CHECK_MS) return Promise.resolve([]);
    return this.serial(async () => {
      const found = new Map<string, { defaultBranch: string | null; archived: boolean }>();
      const slugs: string[] = [];
      for (const t of teams) {
        for (const r of await this.deps.gh.teamRepos(t)) {
          if (r.archived || (r.pushedAt && this.now() - r.pushedAt > TEAM_STALE_MS)) continue;
          slugs.push(r.slug);
        }
      }
      this.deps.repos.settings.set('repos_team_checked_at', String(this.now()));
      // Team listings don't carry the default branch: one batched lookup for the new ones.
      const fresh = slugs.filter((s) => !this.deps.repos.codeRepos.bySlug(s));
      for (const [k, v] of await this.deps.gh.repoInfos(fresh)) found.set(k, v);
      return this.add(slugs, 'team', { known: found });
    });
  }

  /**
   * Clones under the home folder (the usual places, two levels deep): links a known repo without
   * a local checkout to its clone, and adds clones of the owners Brian already works with.
   */
  scanClones(): Promise<{ added: CodeRepo[]; linked: CodeRepo[] }> {
    return this.serial(async () => {
      const { repos } = this.deps;
      const owners = new Set(repos.codeRepos.list().map((r) => r.slug.split('/')[0]!.toLowerCase()));
      const clones = new Map<string, { slug: string; dir: string }>();
      const visit = (dir: string) => {
        const url = originUrl(dir);
        const slug = url ? slugFromRemote(url) : null;
        if (slug && !clones.has(slug.toLowerCase())) clones.set(slug.toLowerCase(), { slug, dir });
      };
      const children = (dir: string) => {
        try {
          return readdirSync(dir, { withFileTypes: true })
            .filter((e) => e.isDirectory() && !e.name.startsWith('.') && e.name !== 'Library' && e.name !== 'node_modules')
            .map((e) => join(dir, e.name));
        } catch {
          return [];
        }
      };
      for (const root of CLONE_ROOTS) {
        const base = join(this.deps.home, root);
        if (!existsSync(base)) continue;
        for (const a of children(base)) {
          visit(a);
          if (root !== '') for (const b of children(a)) visit(b); // owner/name layouts
        }
      }
      const linked: CodeRepo[] = [];
      for (const r of repos.codeRepos.list()) {
        const dir = !r.localPath ? clones.get(r.slug.toLowerCase())?.dir : undefined;
        if (dir) linked.push(repos.codeRepos.update(r.id, { localPath: dir }));
      }
      const candidates = [...clones.values()].filter((c) => owners.has(c.slug.split('/')[0]!.toLowerCase()));
      const localPaths = new Map(candidates.map((c) => [c.slug.toLowerCase(), c.dir]));
      const added =
        this.enabled() && candidates.length
          ? await this.add(
              candidates.map((c) => c.slug),
              'clone',
              { localPaths },
            )
          : [];
      repos.settings.set('repos_clones_scanned_at', String(this.now()));
      return { added, linked };
    });
  }

  info(): RepoDiscoveryInfo {
    const at = (k: string) => Number(this.deps.repos.settings.get(k) || 0) || null;
    return {
      enabled: this.enabled(),
      dismissed: [...this.dismissed()],
      teamCheckedAt: at('repos_team_checked_at'),
      clonesScannedAt: at('repos_clones_scanned_at'),
    };
  }

  /** The first clone scan happens once, after the first poll that added anything. */
  scannedOnce(): boolean {
    return !!this.deps.repos.settings.get('repos_clones_scanned_at');
  }
}
