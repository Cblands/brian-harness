import { useEffect, useState } from 'react';
import type { GitHubSettings, ReviewEffort } from '@shared/types';
import { REVIEW_EFFORTS } from '@shared/types';
import { api, formatRelative } from '../../api';
import { useIpcQuery } from '../../hooks/useIpcQuery';
import { useSettings } from '../../hooks/useSettings';
import { useData } from '../../stores/data';
import { ListEditor, MyTeams, People } from './GitHubPeople';

export function GitHubPanel() {
  const { showError, navigate } = useData();
  // Optimistic: controls reflect the change immediately; the saved result replaces it.
  const { settings: g, save } = useSettings('github:getSettings', 'github:setSettings', {
    onError: showError,
    optimistic: (cur, patch) => ({ ...cur, ...patch }) as GitHubSettings,
  });
  const [myTeams, setMyTeams] = useState<string[] | null>(null);
  const [teamsError, setTeamsError] = useState<string | null>(null);
  // Declared between the settings and status hooks so the three reads go out in that order.
  useEffect(() => {
    api
      .invoke('github:myTeams')
      .then(setMyTeams)
      .catch((e: unknown) => setTeamsError(e instanceof Error ? e.message : String(e)));
  }, [showError]);
  const { data: status, setData: setStatus } = useIpcQuery('github:status', { on: 'prs:changed', onError: showError });
  if (!g) return null;

  return (
    <div className="stack" style={{ maxWidth: 760 }}>
      <div className="card stack">
        <strong>Connection</strong>
        <span className="small">
          {status
            ? status.loggedIn
              ? `Using the GitHub CLI as @${status.login}${status.lastPollAt ? ` · last refresh ${formatRelative(status.lastPollAt)}` : ''}`
              : (status.detail ?? 'Checking…')
            : 'Checking…'}
        </span>
        <span className="muted small">
          Brian reads PRs with your own <code>gh</code> login. Nothing is posted to GitHub; reviews stay local.
        </span>
        <div className="row">
          <button onClick={() => api.invoke('prs:refresh').then(setStatus).catch(showError)}>Refresh now</button>
          <button className="link" onClick={() => navigate({ view: 'prs' })}>
            Open PRs
          </button>
        </div>
      </div>
      <div className="card stack">
        <strong>Team</strong>
        <span className="muted small">Your own PRs and PRs requesting your review are always included. Add people and teams whose PRs you want to see.</span>
        <MyTeams teams={myTeams} error={teamsError} selected={g.teams} onChange={(teams) => void save({ teams })} />
        <label className="row small">
          <input type="checkbox" checked={g.autoTeammates} onChange={(e) => void save({ autoTeammates: e.target.checked })} />
          Include PRs opened by everyone in my selected teams
        </label>
        <label className="row small">
          <input type="checkbox" checked={g.includeBots} onChange={(e) => void save({ includeBots: e.target.checked })} />
          Include PRs opened by bots (Dependabot, Renovate, GitHub Actions…)
        </label>
        <People g={g} save={save} login={status?.login ?? null} />
        <ListEditor label="Add people" placeholder="GitHub login" values={g.teammates} onChange={(teammates) => void save({ teammates })} />
        <ListEditor
          label="Other teams"
          placeholder="org/team-slug"
          values={g.teams.filter((t) => !myTeams?.includes(t))}
          onChange={(others) => void save({ teams: [...g.teams.filter((t) => myTeams?.includes(t)), ...others] })}
        />
        <ListEditor label="Only these owners" placeholder="org or user (empty = anywhere)" values={g.owners} onChange={(owners) => void save({ owners })} />
      </div>
      <div className="card stack">
        <strong>Polling and reviews</strong>
        <div className="row wrap small">
          <label className="row">
            Refresh every
            <select value={g.pollMinutes} onChange={(e) => void save({ pollMinutes: Number(e.target.value) })}>
              {[0, 1, 2, 3, 5, 10, 15, 30, 60].map((m) => (
                <option key={m} value={m}>
                  {m === 0 ? 'never (manual only)' : `${m} min`}
                </option>
              ))}
            </select>
          </label>
          <label className="row">
            Effort
            <select aria-label="Review effort" value={g.reviewEffort} onChange={(e) => void save({ reviewEffort: e.target.value as ReviewEffort })}>
              {REVIEW_EFFORTS.map((x) => (
                <option key={x} value={x}>
                  {x === 'default' ? "Claude Code's default" : x}
                </option>
              ))}
            </select>
          </label>
        </div>
        <span className="muted small">Effort applies to Claude Code in reviews, comment reviews and conflict resolution.</span>
      </div>
    </div>
  );
}
