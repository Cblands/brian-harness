import { useCallback, useEffect, useState, type ReactNode } from 'react';
import type { InvokeRequest } from '@shared/ipc';
import type { GitHubSettings, GitHubStatus } from '@shared/types';
import { errorHint } from '@shared/errorHints';
import { api } from '../../../api';
import { useData } from '../../../stores/data';
import { ListEditor, MyTeams, People } from '../../settings/GitHubPeople';
import { CopyCommand } from '../../settings/ToolsCard';
import { TestResult, errText, useCopy } from '../shared';

export function GitHubStep() {
  const { showError } = useData('showError');
  const copy = useCopy();
  const [status, setStatus] = useState<GitHubStatus | null>(null);
  const [g, setG] = useState<GitHubSettings | null>(null);
  const [teams, setTeams] = useState<string[] | null>(null);
  const [teamsError, setTeamsError] = useState<string | null>(null);
  const [result, setResult] = useState<{ ok: boolean; text: ReactNode } | null>(null);
  const [testing, setTesting] = useState(false);
  const load = useCallback(() => {
    api.invoke('github:status').then(setStatus).catch(showError);
    api.invoke('github:getSettings').then(setG).catch(showError);
    api
      .invoke('github:myTeams')
      .then((t) => {
        setTeams(t);
        setTeamsError(null);
      })
      .catch((e: unknown) => setTeamsError(errText(e)));
  }, [showError]);
  useEffect(() => {
    load();
    const status = () =>
      void api
        .invoke('github:status')
        .then(setStatus)
        .catch(() => {});
    const offs = [api.on('prs:changed', status), api.on('prs:polled', status)];
    return () => offs.forEach((off) => off());
  }, [load]);
  const save = (patch: NonNullable<InvokeRequest<'github:setSettings'>>) => api.invoke('github:setSettings', patch).then(setG).catch(showError);
  const instructions = (msg: string) =>
    /not installed/i.test(msg) ? (
      <>
        The GitHub CLI isn&apos;t installed. Install it with <CopyCommand cmd="brew install gh" onCopy={copy} />, then sign in with{' '}
        <CopyCommand cmd="gh auth login" onCopy={copy} /> and Test again.
      </>
    ) : /not logged in/i.test(msg) ? (
      <>
        <code>gh</code> is installed but not signed in. Run <CopyCommand cmd="gh auth login" onCopy={copy} /> in Terminal, then Test again.
      </>
    ) : (
      <>
        {errorHint(msg) ?? 'The search failed.'} <span className="muted">({msg.slice(0, 240)})</span>
      </>
    );
  const test = async () => {
    setTesting(true);
    setResult(null);
    try {
      const r = await api.invoke('onboarding:testGithub');
      setResult({ ok: true, text: `Signed in as @${r.login}; ${r.count === 20 ? '20 or more' : r.count} open PR${r.count === 1 ? '' : 's'} involve you.` });
      load();
      void api
        .invoke('prs:refresh')
        .then(setStatus)
        .catch(() => {});
    } catch (e) {
      setResult({ ok: false, text: instructions(errText(e)) });
    } finally {
      setTesting(false);
    }
  };
  return (
    <div className="stack">
      <div className="card stack small">
        <strong>Your gh login</strong>
        {status?.loggedIn ? (
          <span>Using the GitHub CLI as @{status.login}. Brian reads with it; nothing is posted unless you allow it.</span>
        ) : status?.detail ? (
          <span>{instructions(status.detail)}</span>
        ) : (
          <span className="muted">Brian reads PRs with your own gh login. Test checks it.</span>
        )}
        <div className="row">
          <button disabled={testing} onClick={() => void test()}>
            {testing ? 'Testing…' : 'Test'}
          </button>
        </div>
        <TestResult result={result} />
      </div>
      {g && (
        <div className="card stack small">
          <strong>Team</strong>
          <MyTeams teams={teams} error={teamsError} selected={g.teams} onChange={(t) => void save({ teams: t })} />
          <People g={g} save={save} login={status?.login ?? null} />
          <ListEditor label="Add people" placeholder="GitHub login" values={g.teammates} onChange={(teammates) => void save({ teammates })} />
          <ListEditor label="Only these owners" placeholder="org or user (empty = anywhere)" values={g.owners} onChange={(owners) => void save({ owners })} />
          <label className="row">
            <input type="checkbox" checked={g.includeBots} onChange={(e) => void save({ includeBots: e.target.checked })} />
            Include bot PRs (Dependabot, Renovate…)
          </label>
          <span className="muted">☆ stars a teammate: their PRs get their own section and reach Attention.</span>
        </div>
      )}
    </div>
  );
}
