import { useEffect, useState } from 'react';
import type { GitHubSettings, ReviewEffort } from '@shared/types';
import { REVIEW_EFFORTS } from '@shared/types';
import { INBOX_KINDS } from '@shared/inboxTiers';
import { AUTONOMY_LABELS } from '@shared/autonomy';
import { api, formatRelative } from '../../api';
import { useIpcQuery } from '../../hooks/useIpcQuery';
import { useSettings } from '../../hooks/useSettings';
import { useData } from '../../stores/data';
import { ListEditor, MyTeams, People } from './GitHubPeople';
import { InboxSuggestions } from './InboxSuggestions';
import { MutesCard } from './MutesCard';

export function GitHubPanel() {
  const { showError, navigate } = useData('showError', 'navigate');
  // Optimistic: controls reflect the change immediately; the saved result replaces it.
  const { settings: g, save } = useSettings('github:getSettings', 'github:setSettings', {
    onError: showError,
    optimistic: (cur, patch) => ({ ...cur, ...patch, inboxTiers: { ...cur.inboxTiers, ...(patch.inboxTiers ?? {}) } }) as GitHubSettings,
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
  const { data: status, setData: setStatus } = useIpcQuery('github:status', { on: ['prs:changed', 'prs:polled'], onError: showError });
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
      <GitHubWrites />
      <div className="card stack">
        <strong>Local checkouts</strong>
        <span className="muted small">
          Repos, their local clones and their test commands moved to{' '}
          <button className="link" onClick={() => navigate({ view: 'settings', tab: 'repos' })}>
            Settings › Repos
          </button>
          {Object.keys(g.localRepos).length ? ` (${Object.keys(g.localRepos).length} mapped).` : '.'}
        </span>
      </div>
      <div className="card stack">
        <strong>Inbox notifications</strong>
        <span className="muted small">
          <b>Attention</b> counts toward the badge and shows a banner; <b>Activity</b> goes to a collapsed section of the Inbox; <b>Off</b> creates nothing.
          Bots never reach Attention: bot comments on your PRs collect in one row per PR, and bot approvals keep one row per reviewer, updated in place. The
          first refresh after setup only records a baseline.
        </span>
        <table className="tiers small" data-testid="inbox-tiers">
          <tbody>
            {INBOX_KINDS.map((k) => (
              <tr key={k.kind} data-kind={k.kind}>
                <td>{k.label}</td>
                <td className="nowrap" style={{ textAlign: 'right' }}>
                  <span className="seg" role="radiogroup" aria-label={k.label}>
                    {(['attention', 'activity', 'off'] as const).map((t) => (
                      <button
                        key={t}
                        role="radio"
                        aria-checked={g.inboxTiers[k.kind] === t}
                        className={g.inboxTiers[k.kind] === t ? 'on' : ''}
                        onClick={() => void save({ inboxTiers: { [k.kind]: t } })}
                      >
                        {t === 'attention' ? 'Attention' : t === 'activity' ? 'Activity' : 'Off'}
                      </button>
                    ))}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <label className="row small">
          <input type="checkbox" checked={g.starredAttention} onChange={(e) => void save({ starredAttention: e.target.checked })} />
          Any event on a starred teammate's PR goes to Attention (new PR, review requested, approvals, comments)
        </label>
        <InboxSuggestions tiers={g.inboxTiers} onMove={(kind, tier) => void save({ inboxTiers: { [kind]: tier } })} />
      </div>
      <MutesCard />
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
            Put the diff in the prompt when under
            <select value={g.inlineDiffChars} onChange={(e) => void save({ inlineDiffChars: Number(e.target.value) })}>
              {[...new Set([5000, 10000, 20000, 40000, 100000, g.inlineDiffChars])]
                .sort((a, b) => a - b)
                .map((c) => (
                  <option key={c} value={c}>
                    {`${c / 1000}k characters`}
                  </option>
                ))}
            </select>
          </label>
        </div>
        <span className="muted small">
          Small diffs go into the prompt whole (cheaper than tool calls). Larger ones are not sent: the model gets the list of changed files and reads each
          file&apos;s diff itself (git in a checkout, or the pr_diff tool).
        </span>
        <div className="stack small" data-testid="followup-settings">
          <label className="row">
            <input type="checkbox" checked={g.followUp.enabled} onChange={(e) => void save({ followUp: { ...g.followUp, enabled: e.target.checked } })} />
            <strong>Follow up on reviews I post</strong>
          </label>
          <span className="muted">
            Every comment Brian posts for you becomes a followed thread. When the author replies or pushes, Brian checks the code: verified fixes are resolved
            (Autonomy › resolve threads), anything else lands on the PR&apos;s Threads page with a drafted reply for you to post. One Inbox row per PR.
          </span>
          {g.followUp.enabled && (
            <div className="row wrap">
              <label className="row" title="A check waits until the author has stopped pushing for this long">
                Check once pushing stops for
                <input
                  type="number"
                  min={0}
                  max={240}
                  value={g.followUp.quietMinutes}
                  onChange={(e) => void save({ followUp: { ...g.followUp, quietMinutes: Math.max(0, Number(e.target.value) || 0) } })}
                  style={{ width: 56 }}
                />
                min
              </label>
              <label className="row">
                At most
                <input
                  type="number"
                  min={1}
                  max={100}
                  value={g.followUp.dailyCap}
                  onChange={(e) => void save({ followUp: { ...g.followUp, dailyCap: Math.max(1, Number(e.target.value) || 1) } })}
                  style={{ width: 56 }}
                />
                checks per PR a day
              </label>
              <label className="row" title="Lines changed outside your threads since your review that make Brian suggest a fresh review">
                Suggest a re-review after
                <input
                  type="number"
                  min={10}
                  max={100000}
                  value={g.followUp.reReviewLines}
                  onChange={(e) => void save({ followUp: { ...g.followUp, reReviewLines: Math.max(10, Number(e.target.value) || 10) } })}
                  style={{ width: 72 }}
                />
                changed lines
              </label>
            </div>
          )}
        </div>
        <div className="row wrap small">
          <label className="row">
            Review mode
            <select aria-label="Review mode" value={g.reviewMode} onChange={(e) => void save({ reviewMode: e.target.value as 'agent' | 'diff' })}>
              <option value="agent">Agent: reads the repo (Claude subscription)</option>
              <option value="diff">Diff only (any account)</option>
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
        <label className="row small">
          <input type="checkbox" checked={g.reviewRelated} onChange={(e) => void save({ reviewRelated: e.target.checked })} />
          Agent reviews also read related repos (up to 5): the repo&apos;s list in Settings › Repos, then listed repos the PR names
        </label>
        <span className="muted small">
          Agent reviews check out the PR head in a throwaway worktree and let Claude Code read files, search, run read-only git and cat / head / tail / wc / ls
          (no edits, no network, nothing outside the checkouts, never your keys or logins) to confirm issues before reporting them. Every changed source and
          test file must be read; Brian sends the agent back once for any it skipped. They take longer and use more of the plan than diff-only reviews. Other
          accounts and models always review the diff only. Effort applies to Claude Code in reviews, comment reviews and conflict resolution.
        </span>
      </div>
    </div>
  );
}

/** Summary of the GitHub task kinds' autonomy, linking to Settings › Autonomy. */
function GitHubWrites() {
  const { taskTypes, navigate } = useData('taskTypes', 'navigate');
  const gh = taskTypes.filter((t) => t.integration === 'github');
  return (
    <div className="card stack" data-testid="github-writes">
      <strong>Write actions</strong>
      <span className="small">
        {gh.map((t, i) => (
          <span key={t.kind}>
            {i > 0 && ' · '}
            {t.kind.replace('github.', '').replace(/_/g, ' ')}: <strong>{AUTONOMY_LABELS[t.autonomy].label}</strong>
          </span>
        ))}
      </span>
      <span className="muted small">
        Posting reviews, replying to and resolving threads, pushing conflict resolutions, merge and close each follow their autonomy level. Pushes are never
        forced, and every write is recorded in the audit log.{' '}
        <button className="link" onClick={() => navigate({ view: 'settings', tab: 'autonomy' })}>
          Change in Settings › Autonomy
        </button>
      </span>
    </div>
  );
}
