import { useEffect, useState } from 'react';
import type { GitHubSettings, TeamMembers } from '@shared/types';
import { api, formatRelative } from '../../api';
import { StarButton } from '../../components/Star';

export function ListEditor({ label, placeholder, values, onChange }: { label: string; placeholder: string; values: string[]; onChange(v: string[]): void }) {
  const [draft, setDraft] = useState('');
  const add = () => {
    const v = draft.trim().replace(/^@/, '');
    if (!v || values.includes(v)) return setDraft('');
    onChange([...values, v]);
    setDraft('');
  };
  return (
    <div className="stack" style={{ gap: 6 }}>
      <span className="small strong">{label}</span>
      <div className="row wrap small">
        {values.map((v) => (
          <span key={v} className="chip">
            {v}{' '}
            <button className="link" aria-label={`Remove ${v}`} onClick={() => onChange(values.filter((x) => x !== v))}>
              ×
            </button>
          </span>
        ))}
        <input
          placeholder={placeholder}
          value={draft}
          aria-label={`Add ${label.toLowerCase()}`}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && add()}
        />
        <button disabled={!draft.trim()} onClick={add}>
          Add
        </button>
      </div>
    </div>
  );
}

/** Teams gh says I belong to, as checkboxes (nothing about the user is hardcoded). */
export function MyTeams({
  teams,
  error,
  selected,
  onChange,
}: {
  teams: string[] | null;
  error: string | null;
  selected: string[];
  onChange(v: string[]): void;
}) {
  if (error) return <span className="muted small">Couldn't list your teams: {error}</span>;
  if (!teams) return <span className="muted small">Loading your teams…</span>;
  if (!teams.length) return <span className="muted small">gh reports no team memberships.</span>;
  return (
    <div className="stack" style={{ gap: 6 }}>
      <span className="small strong">My teams</span>
      <div className="row wrap small">
        {teams.map((t) => (
          <label key={t} className="row">
            <input
              type="checkbox"
              checked={selected.includes(t)}
              onChange={(e) => onChange(e.target.checked ? [...selected, t] : selected.filter((x) => x !== t))}
            />
            {t}
          </label>
        ))}
      </div>
    </div>
  );
}

/**
 * Everyone whose PRs are subscribed: team members (auto, from GitHub), people added by hand,
 * and starred people. Stars put a person's PRs in the Starred section.
 */
export function People({ g, save, login }: { g: GitHubSettings; save(p: Partial<GitHubSettings>): unknown; login: string | null }) {
  const [tm, setTm] = useState<TeamMembers | null>(null);
  const [busy, setBusy] = useState(false);
  const teamsKey = g.teams.join(',');
  useEffect(() => {
    api
      .invoke('github:teamMembers')
      .then(setTm)
      .catch(() => {});
  }, [teamsKey]);
  const lower = (s: string) => s.toLowerCase();
  const people = new Map<string, { login: string; teams: string[]; added: boolean }>();
  const add = (l: string, patch: Partial<{ teams: string[]; added: boolean }>) => {
    const cur = people.get(lower(l)) ?? { login: l, teams: [], added: false };
    people.set(lower(l), { ...cur, teams: [...cur.teams, ...(patch.teams ?? [])], added: cur.added || !!patch.added });
  };
  if (g.autoTeammates) for (const [team, ms] of Object.entries(tm?.members ?? {})) for (const m of ms) add(m, { teams: [team.split('/')[1] ?? team] });
  for (const t of g.teammates) add(t, { added: true });
  for (const s of g.starred) add(s, {});
  if (login) people.delete(lower(login));
  const rows = [...people.values()].sort(
    (a, b) => Number(isStar(b.login)) - Number(isStar(a.login)) || a.login.localeCompare(b.login, undefined, { sensitivity: 'base' }),
  );
  function isStar(l: string) {
    return g.starred.some((s) => lower(s) === lower(l));
  }
  const toggle = (l: string) => void save({ starred: isStar(l) ? g.starred.filter((s) => lower(s) !== lower(l)) : [...g.starred, l] });

  return (
    <div className="stack" style={{ gap: 6 }}>
      <div className="row small">
        <span className="strong">People ({rows.length})</span>
        <span className="muted">
          {tm?.fetchedAt ? `team members updated ${formatRelative(tm.fetchedAt)}` : g.teams.length ? 'loading team members…' : 'select teams above'}
        </span>
        {tm?.error && <span style={{ color: 'var(--danger)' }}>({tm.error})</span>}
        <button
          className="link"
          disabled={busy || !g.teams.length}
          onClick={() => {
            setBusy(true);
            api
              .invoke('github:teamMembers', { refresh: true })
              .then(setTm)
              .finally(() => setBusy(false));
          }}
        >
          {busy ? 'Refreshing…' : 'Refresh'}
        </button>
      </div>
      {rows.length > 0 && (
        <table className="people">
          <tbody>
            {rows.map((p) => (
              <tr key={p.login}>
                <td style={{ width: 24 }}>
                  <StarButton login={p.login} on={isStar(p.login)} onToggle={() => toggle(p.login)} />
                </td>
                <td className="small">{p.login}</td>
                <td className="small muted">{[...new Set(p.teams)].join(', ') || (p.added ? 'added' : 'starred')}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
