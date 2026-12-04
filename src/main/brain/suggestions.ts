import type { BrainSuggestion } from '@shared/brain';
import type { DB } from '../db/db';
import type { Repos } from '../db/repos/index';
import { readGitHubSettings } from '../github/monitor';

const DISMISSED = 'brain_suggestions_dismissed';

/**
 * People and services Brian already knows about but has no note for: GitHub
 * teammates, stars and team members; configured repos, runbooks and alert sources. Shown as
 * one-click "add as note" suggestions; nothing is created by itself.
 */
export function brainSuggestions(repos: Repos, db: DB): BrainSuggestion[] {
  const dismissed = new Set(dismissedKeys(repos));
  const have = (kind: string) => new Set(repos.brainNotes.listByKind(kind, 10_000).map((n) => n.title.trim().toLowerCase()));
  const people = have('person');
  const services = have('service');
  const out: BrainSuggestion[] = [];
  const add = (s: BrainSuggestion) => {
    const titles = s.kind === 'person' ? people : services;
    if (dismissed.has(s.key) || titles.has(s.title.toLowerCase()) || out.some((o) => o.key === s.key)) return;
    out.push(s);
  };

  const gh = readGitHubSettings(repos);
  const teamOf = new Map<string, string[]>();
  try {
    const cache = JSON.parse(repos.settings.get('github_team_members') || '{}') as { members?: Record<string, string[]> };
    for (const [team, logins] of Object.entries(cache.members ?? {})) for (const l of logins) teamOf.set(l, [...(teamOf.get(l) ?? []), team]);
  } catch {
    // No cache yet.
  }
  const logins = [...new Set([...gh.starred, ...gh.teammates, ...teamOf.keys()])];
  for (const login of logins) {
    const teams = teamOf.get(login) ?? [];
    const why = [
      gh.starred.includes(login) ? 'starred' : null,
      gh.teammates.includes(login) ? 'teammate' : null,
      teams.length ? `member of ${teams.join(', ')}` : null,
    ].filter(Boolean);
    add({
      key: `person:${login.toLowerCase()}`,
      kind: 'person',
      title: login,
      body: `- GitHub: @${login}\n${teams.length ? `- Teams: ${teams.join(', ')}\n` : ''}- Role:\n- Owns:\n- Working with them:`,
      from: `GitHub (${why.join(', ')})`,
      sourceRef: `https://github.com/${login}`,
    });
  }

  for (const r of repos.codeRepos.list()) {
    add({
      key: `service:repo:${r.slug.toLowerCase()}`,
      kind: 'service',
      title: r.slug,
      body: `- Repo: ${r.slug}${r.defaultBranch ? ` (default branch ${r.defaultBranch})` : ''}\n${r.testCommand ? `- Tests: \`${r.testCommand}\`\n` : ''}- What it does:\n- Owners:\n- Runbooks / dashboards:`,
      from: 'Settings › Repos',
      sourceRef: `https://github.com/${r.slug}`,
    });
  }
  for (const rb of repos.runbooks.list()) {
    if (rb.isDefault) continue;
    add({
      key: `service:runbook:${rb.id}`,
      kind: 'service',
      title: rb.name,
      body: `- Runbook: ${rb.name}\n${rb.repos?.length ? `- Repos: ${rb.repos.join(', ')}\n` : ''}${rb.logEnv ? `- Logs in: ${rb.logEnv}\n` : ''}- What it does:\n- Owners:`,
      from: 'On-call runbooks',
      sourceRef: null,
    });
  }
  const sources = db
    .prepare("SELECT source, COUNT(*) AS n FROM alerts WHERE source IS NOT NULL AND source != '' GROUP BY source ORDER BY n DESC LIMIT 20")
    .all() as { source: string; n: number }[];
  for (const s of sources) {
    add({
      key: `service:alert-source:${s.source.toLowerCase()}`,
      kind: 'service',
      title: s.source,
      body: `- Alert source: ${s.source} (${s.n} alert${s.n === 1 ? '' : 's'} seen)\n- What it monitors:\n- Owners:\n- First steps:`,
      from: 'On-call alerts',
      sourceRef: null,
    });
  }
  return out;
}

export function dismissedKeys(repos: Pick<Repos, 'settings'>): string[] {
  try {
    const v = JSON.parse(repos.settings.get(DISMISSED) || '[]') as unknown;
    return Array.isArray(v) ? v.map(String) : [];
  } catch {
    return [];
  }
}

export function dismissSuggestion(repos: Pick<Repos, 'settings'>, key: string): void {
  repos.settings.set(DISMISSED, JSON.stringify([...new Set([...dismissedKeys(repos), key])].slice(-2000)));
}
