import { useState } from 'react';
import { api, formatTime } from '../api';
import { useJob } from '../components/Jobs';
import { Markdown } from '../components/Markdown';
import { PrRunPage, RunProgress } from '../components/PrRunPage';
import { useIpcQuery } from '../hooks/useIpcQuery';
import { useData } from '../stores/data';
import { AutonomyHint, PendingProposal, confirmWrite, writeLabel } from './Autonomy';

/** An agent's conflict resolution for one of my PRs: the report, then Push or Discard. */
export function ConflictResolutionView({ id }: { id: string }) {
  const { showError, notify, navigate } = useData();
  const { data, reload: load } = useIpcQuery('prs:getConflictResolution', { args: { id }, on: 'prs:changed', onError: showError });
  const [busy, setBusy] = useState(false);
  const job = useJob(data?.run.status === 'running' ? id : null);

  if (!data) return <div className="page" />;
  const { run, pr, note, autonomy, account, proposal } = data;
  const pushable = run.status === 'ready' || run.status === 'clean';

  const push = () => {
    if (
      !confirmWrite(
        autonomy,
        `Push the merge commit to ${run.headRef} on GitHub${pr ? ` (${pr.repo}#${pr.number})` : ''}?\n\nThis is a plain push: it fails if the branch changed since the merge was prepared. It never force-pushes.`,
      )
    )
      return;
    setBusy(true);
    api
      .invoke('prs:pushConflictResolution', { id })
      .then((r) => notify(r.executed ? 'Pushed; GitHub will recompute mergeability' : 'Proposal added to the Inbox; nothing was pushed'))
      .then(load)
      .catch(showError)
      .finally(() => setBusy(false));
  };
  const discard = () => {
    if (!confirm('Discard this resolution and delete its local worktree?')) return;
    setBusy(true);
    api
      .invoke('prs:discardConflictResolution', { id })
      .then(load)
      .catch(showError)
      .finally(() => setBusy(false));
  };

  return (
    <PrRunPage
      onBack={() => navigate({ view: 'prs', prId: run.prId })}
      bareBack
      pr={pr}
      titlePrefix="Conflicts in "
      fallbackTitle={note?.title ?? 'Conflict resolution'}
      meta={
        <>
          <span>Started {formatTime(run.createdAt)}</span>
          <span>
            <code>{run.baseRef}</code> → <code>{run.headRef}</code>
          </span>
          {account && <span className="chip">{account}</span>}
          {run.modelId && <span className="chip">{run.modelId}</span>}
          {run.files.length > 0 && (
            <span>
              {run.files.length} conflicted file{run.files.length === 1 ? '' : 's'}
            </span>
          )}
        </>
      }
    >
      {run.status === 'running' && <RunProgress card text={job?.progress ?? run.progress ?? 'Working'} job={job} />}
      {run.status === 'error' && (
        <div className="card stack" style={{ marginTop: 16 }}>
          <span className="error-text">{run.errorText === 'Stopped by you' ? 'Stopped.' : `Failed: ${run.errorText}`}</span>
          {run.worktreePath && (
            <span className="small muted">
              The worktree is kept for inspection at <code>{run.worktreePath}</code>.{' '}
              <button className="link" disabled={busy} onClick={discard}>
                Delete it
              </button>
            </span>
          )}
        </div>
      )}
      {run.status === 'pushed' && (
        <div className="card" style={{ marginTop: 16 }}>
          Pushed to <code>{run.headRef}</code> {run.pushedAt ? formatTime(run.pushedAt) : ''}.
        </div>
      )}
      {run.status === 'discarded' && (
        <div className="card muted" style={{ marginTop: 16 }}>
          Discarded; nothing was pushed.
        </div>
      )}

      {pushable && <PendingProposal proposal={proposal} onDone={load} />}
      {pushable && (
        <div className="card stack" style={{ marginTop: 16 }}>
          <div className="row">
            <strong>Not pushed yet</strong>
            <span className="spacer" />
            <button disabled={busy} onClick={discard}>
              Discard
            </button>
            {autonomy !== 'observe' && (
              <button className="primary" disabled={busy} onClick={push}>
                {busy ? 'Working…' : writeLabel(autonomy, `Push to ${run.headRef}`)}
              </button>
            )}
          </div>
          <span className="small muted">
            The merge is committed in a local worktree
            {run.worktreePath && (
              <>
                {' '}
                (<code>{run.worktreePath}</code>)
              </>
            )}
            . Review the report below; you can also open the worktree and run tests before pushing.
            <AutonomyHint kind="github.push" level={autonomy} />
          </span>
        </div>
      )}

      {note && (
        <div className="card" style={{ marginTop: 16 }}>
          <Markdown text={note.body} />
        </div>
      )}
    </PrRunPage>
  );
}
