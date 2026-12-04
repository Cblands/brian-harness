import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { RepoDiscovery, originUrl, slugFromRemote } from '../src/main/code/repoDiscovery';
import { localFiles, suggestCommands } from '../src/main/code/repoCommands';
import { GhClient } from '../src/main/github/client';
import { testDb } from './helpers/db';

const tmp = mkdtempSync(join(tmpdir(), 'brian-repos-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

/** A real (empty) git checkout whose origin is `url`. */
function clone(home: string, rel: string, url: string) {
  const dir = join(home, rel);
  mkdirSync(dir, { recursive: true });
  execFileSync('git', ['init', '-q', dir]);
  execFileSync('git', ['-C', dir, 'remote', 'add', 'origin', url]);
  return dir;
}

function setup(
  infos: Record<string, { defaultBranch: string | null; archived: boolean }>,
  teamRepos: Record<string, { slug: string; archived: boolean; pushedAt: number }[]> = {},
) {
  const { repos } = testDb();
  const home = mkdtempSync(join(tmp, 'home-'));
  const calls: string[][] = [];
  let now = Date.UTC(2026, 9, 29);
  const gh = {
    repoInfos: async (slugs: string[]) => {
      calls.push(slugs);
      return new Map(slugs.filter((s) => infos[s]).map((s) => [s.toLowerCase(), infos[s]!]));
    },
    teamRepos: async (team: string) => teamRepos[team] ?? [],
  };
  const d = new RepoDiscovery({ repos, gh, shellPath: async () => process.env.PATH ?? '', home, now: () => now });
  return { repos, d, home, calls, tick: (ms: number) => (now += ms), now: () => now };
}

describe('repo discovery', () => {
  it('reads GitHub slugs from remotes and .git/config', () => {
    expect(slugFromRemote('git@github.com:Acme/web.git')).toBe('Acme/web');
    expect(slugFromRemote('https://github.com/acme/api-server')).toBe('acme/api-server');
    expect(slugFromRemote('ssh://git@github.com/acme/x.y.git')).toBe('acme/x.y');
    expect(slugFromRemote('https://gitlab.com/acme/web.git')).toBeNull();
    const dir = clone(tmp, 'c1', 'git@github.com:acme/web.git');
    expect(originUrl(dir)).toBe('git@github.com:acme/web.git');
    expect(originUrl(tmp)).toBeNull();
  });

  it('adds PR repos with their default branch and a found clone, in one batched lookup; skips archived, unknown, existing and removed ones', async () => {
    const { repos, d, home, calls } = setup({
      'acme/web': { defaultBranch: 'main', archived: false },
      'acme/old': { defaultBranch: 'main', archived: true },
      'acme/api': { defaultBranch: 'trunk', archived: false },
    });
    const local = clone(home, 'code/acme/web', 'git@github.com:acme/web.git');
    repos.codeRepos.create({ slug: 'acme/mine' });
    d.dismiss('Acme/Api');
    const added = await d.fromPrs(['acme/web', 'acme/web', 'acme/old', 'acme/gone', 'acme/mine', 'acme/api']);
    expect(added.map((r) => [r.slug, r.defaultBranch, r.source, r.localPath])).toEqual([['acme/web', 'main', 'prs', local]]);
    expect(calls).toEqual([['acme/web', 'acme/old', 'acme/gone']]);
    d.setEnabled(false);
    expect(await d.fromPrs(['acme/other'])).toEqual([]);
  });

  it("adds the selected teams' repos at most daily, skipping archived ones and repos untouched for a year", async () => {
    const day = 86_400_000;
    const t0 = Date.UTC(2026, 9, 29);
    const { d, tick } = setup(
      { 'acme/fresh': { defaultBranch: 'main', archived: false }, 'acme/later': { defaultBranch: 'main', archived: false } },
      {
        'acme/core': [
          { slug: 'acme/fresh', archived: false, pushedAt: t0 - 10 * day },
          { slug: 'acme/stale', archived: false, pushedAt: t0 - 400 * day },
          { slug: 'acme/arch', archived: true, pushedAt: t0 },
        ],
      },
    );
    expect((await d.fromTeams(['acme/core'])).map((r) => [r.slug, r.source])).toEqual([['acme/fresh', 'team']]);
    expect(await d.fromTeams(['acme/core'])).toEqual([]); // checked today already
    tick(day + 1);
    expect(await d.fromTeams(['acme/core'])).toEqual([]); // nothing new, but it looked again
    expect(d.info().teamCheckedAt).toBeGreaterThan(t0);
  });

  it('scans clones once: links listed repos to their clone and adds clones of the owners already in use', async () => {
    const { repos, d, home } = setup({ 'acme/tools': { defaultBranch: 'main', archived: false } });
    const listed = repos.codeRepos.create({ slug: 'acme/web' });
    const webDir = clone(home, 'Documents/projects/web', 'https://github.com/acme/web.git');
    const toolsDir = clone(home, 'code/acme/tools', 'git@github.com:acme/tools.git');
    clone(home, 'code/someone/else', 'git@github.com:someone/else.git');
    clone(home, 'Library/Caches/x', 'git@github.com:acme/hidden.git');
    expect(d.scannedOnce()).toBe(false);
    const r = await d.scanClones();
    expect(r.linked.map((x) => [x.id, x.localPath])).toEqual([[listed.id, webDir]]);
    expect(r.added.map((x) => [x.slug, x.source, x.localPath])).toEqual([['acme/tools', 'clone', toolsDir]]);
    expect(repos.codeRepos.bySlug('someone/else')).toBeNull();
    expect(d.scannedOnce()).toBe(true);
  });

  it('builds one aliased GraphQL query per 50 repos for default branches', async () => {
    const seen: string[] = [];
    const gh = new GhClient(
      async () => '',
      async (args) => {
        const q = args[args.indexOf('-f') + 1]!;
        seen.push(q);
        const n = (q.match(/repository\(/g) ?? []).length;
        return JSON.stringify({
          data: Object.fromEntries(
            Array.from({ length: n }, (_, i) => [
              `r${i}`,
              i === 0 ? { nameWithOwner: `Acme/R${seen.length}`, isArchived: false, defaultBranchRef: { name: 'main' } } : null,
            ]),
          ),
        });
      },
    );
    const slugs = Array.from({ length: 60 }, (_, i) => `acme/r${i}`);
    const out = await gh.repoInfos([...slugs, 'not a slug']);
    expect(seen).toHaveLength(2);
    expect(seen[0]).toContain('r49: repository(owner: "acme", name: "r49")');
    expect(out.get('acme/r1')).toEqual({ defaultBranch: 'main', archived: false });
  });
});

describe('command suggestions', () => {
  const repo = (files: Record<string, string>) => {
    const dir = mkdtempSync(join(tmp, 'repo-'));
    for (const [n, t] of Object.entries(files)) writeFileSync(join(dir, n), t);
    return suggestCommands(localFiles(dir));
  };

  it("reads package.json scripts with the right package manager, and ignores npm's placeholder test", async () => {
    expect(await repo({ 'package.json': JSON.stringify({ scripts: { test: 'vitest run', lint: 'eslint .' } }), 'pnpm-lock.yaml': '' })).toEqual({
      testCommand: 'pnpm test',
      lintCommand: 'pnpm lint',
      setupCommand: 'pnpm install --frozen-lockfile',
      from: ['package.json'],
    });
    expect(
      await repo({ 'package.json': JSON.stringify({ scripts: { test: 'echo "Error: no test specified" && exit 1' } }), 'package-lock.json': '{}' }),
    ).toMatchObject({ testCommand: null, setupCommand: 'npm ci' });
  });

  it('falls back to Makefile targets, Go, Rust and Python (uv) manifests', async () => {
    expect(await repo({ Makefile: 'build:\n\tgo build\ntest:\n\tgo test ./...\n', 'go.mod': 'module x' })).toEqual({
      testCommand: 'make test',
      lintCommand: 'go vet ./...',
      setupCommand: null,
      from: ['Makefile', 'go.mod'],
    });
    expect(await repo({ 'pyproject.toml': '[tool.pytest.ini_options]\n[tool.ruff]\n', 'uv.lock': '' })).toEqual({
      testCommand: 'uv run pytest',
      lintCommand: 'uv run ruff check .',
      setupCommand: 'uv sync',
      from: ['pyproject.toml'],
    });
    expect(await repo({ 'README.md': 'hi' })).toEqual({ testCommand: null, lintCommand: null, setupCommand: null, from: [] });
  });
});
