import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, formatRelative } from '../api';
import { levelOf, useData } from '../stores/data';
import { useStarred } from '../components/Star';
import { useIpcQuery } from '../hooks/useIpcQuery';
import { PollError } from './prs/PollError';
import { PrFilters } from './prs/PrFilters';
import { PrSections } from './prs/PrSections';
import type { ActiveWithin, WriteLevels } from './prs/shared';

/** Open PRs (mine + team) from GitHub via gh, with local AI reviews for other people's PRs. */
export function PrsView({ focusId }: { focusId?: string }) {
  const { showError, taskTypes } = useData('showError', 'taskTypes');
  const { data: items, reload: reloadItems } = useIpcQuery('prs:list', { on: 'prs:changed', onError: showError });
  const { data: status, reload: reloadStatus, setData: setStatus } = useIpcQuery('github:status', { on: ['prs:changed', 'prs:polled'], onError: showError });
  const [repo, setRepo] = useState('');
  const [author, setAuthor] = useState('');
  const [onlyRequested, setOnlyRequested] = useState(false);
  const [hideDrafts, setHideDrafts] = useState(true); // drafts are opt-in
  const [activeWithin, setActiveWithin] = useState<ActiveWithin>(7);

  const load = useCallback(() => {
    reloadItems();
    reloadStatus();
  }, [reloadItems, reloadStatus]);

  // Deep link from the inbox: make sure the row is visible, then scroll to it.
  useEffect(() => {
    if (!focusId || !items) return;
    const target = items.find((p) => p.id === focusId);
    if (target && activeWithin !== 'any' && target.updatedAt < Date.now() - activeWithin * 86_400_000) setActiveWithin('any');
    if (target && repo && target.repo !== repo) setRepo('');
    if (target && author && target.authorLogin !== author) setAuthor('');
    requestAnimationFrame(() => document.querySelector(`tr[data-pr="${CSS.escape(focusId)}"]`)?.scrollIntoView({ block: 'center' }));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs for a new link or list; the filters it clears must not run it again
  }, [focusId, items]);

  const repos = useMemo(() => [...new Set((items ?? []).map((p) => p.repo))].sort(), [items]);
  const since = activeWithin === 'any' ? 0 : Date.now() - activeWithin * 86_400_000;
  const visible = (items ?? []).filter(
    (p) =>
      // Opened or any activity (commits, comments, reviews) since then; updatedAt covers both.
      p.updatedAt >= since &&
      (!repo || p.repo === repo) &&
      (!author || p.authorLogin === author) &&
      (!onlyRequested || p.myReviewRequested || p.isMine) &&
      (!hideDrafts || !p.isDraft),
  );
  const hiddenByAge = (items ?? []).filter((p) => p.updatedAt < since).length;
  const { isStarred, toggle } = useStarred();
  // People with PRs in the list: starred first, then alphabetical.
  const authors = useMemo(
    () =>
      [...new Set((items ?? []).map((p) => p.authorLogin).filter((a): a is string => !!a))].sort(
        (a, b) => Number(isStarred(b)) - Number(isStarred(a)) || a.localeCompare(b, undefined, { sensitivity: 'base' }),
      ),
    [items, isStarred],
  );
  const mine = visible.filter((p) => p.isMine);
  const others = visible.filter((p) => !p.isMine && (!onlyRequested || p.myReviewRequested));
  const starredRows = others.filter((p) => isStarred(p.authorLogin));
  const team = others.filter((p) => !isStarred(p.authorLogin));
  const star = { isStarred, toggle };
  const write: WriteLevels = { merge: levelOf(taskTypes, 'github.merge'), close: levelOf(taskTypes, 'github.close') };
  const setupNeeded = status && status.lastPollAt !== null && (!status.ghAvailable || !status.loggedIn);

  return (
    <div className="page">
      <div className="row">
        <h1 style={{ margin: 0 }}>Pull requests</h1>
        <span className="spacer" />
        {status && (
          <span className="muted small">
            {status.polling
              ? 'Refreshing…'
              : status.lastPollAt
                ? `${status.login ? `@${status.login} · ` : ''}${status.lastPollError ? 'refresh failed' : 'updated'} ${formatRelative(status.lastPollAt)}`
                : 'Not polled yet'}
          </span>
        )}
        <button disabled={status?.polling} onClick={() => api.invoke('prs:refresh').then(setStatus).then(load).catch(showError)}>
          Refresh
        </button>
      </div>
      {status?.lastPollError && <PollError text={status.lastPollError} at={status.lastPollAt} polling={status.polling} />}

      {setupNeeded ? (
        <div className="card stack" style={{ marginTop: 16 }}>
          <strong>Connect GitHub</strong>
          <span className="muted">
            Brian reads pull requests through the GitHub CLI using your own login; it stores no token and writes nothing unless you turn on write actions and
            confirm them.
          </span>
          <span>{status!.detail}</span>
          <ol style={{ margin: 0, paddingLeft: 20 }}>
            {!status!.ghAvailable && (
              <li>
                Install it: <code>brew install gh</code>
              </li>
            )}
            <li>
              Sign in: <code>gh auth login</code> (scopes <code>repo</code>, <code>read:org</code>)
            </li>
            <li>Click Refresh.</li>
          </ol>
        </div>
      ) : (
        <>
          <PrFilters
            activeWithin={activeWithin}
            setActiveWithin={setActiveWithin}
            repo={repo}
            setRepo={setRepo}
            repos={repos}
            author={author}
            setAuthor={setAuthor}
            authors={authors}
            isStarred={isStarred}
            onlyRequested={onlyRequested}
            setOnlyRequested={setOnlyRequested}
            hideDrafts={hideDrafts}
            setHideDrafts={setHideDrafts}
          />
          <PrSections
            items={items}
            status={status}
            mine={mine}
            starredRows={starredRows}
            team={team}
            focusId={focusId}
            star={star}
            write={write}
            hiddenByAge={hiddenByAge}
            onShowAll={() => setActiveWithin('any')}
          />
        </>
      )}
    </div>
  );
}
