import { useState } from 'react';
import type { PrListItem } from '@shared/types';
import { api } from '../../api';
import { useData } from '../../stores/data';
import { muteItems, openOnGitHub } from './actions';
import { FailedLine, JobStop, LinkLine, RunningLine } from './actionLines';
import { ActionsMenu } from './ActionsMenu';
import { ChoicePopover } from './ChoicePopover';
import type { Choice, MenuItem } from './shared';

/** Team PRs: the latest local review as a status line, and an Actions menu. */
export function TeamActions({ p }: { p: PrListItem }) {
  const { navigate, showError, notify } = useData('navigate', 'showError', 'notify');
  const [picker, setPicker] = useState(false);
  const r = p.latestReview;
  const running = r?.status === 'running';
  const start = (c: Choice) => api.invoke('prs:review', { prId: p.id, ...c }).then(() => notify('Review started; see Processes'));
  const quick = () =>
    api
      .invoke('prs:reviewDefaults')
      .then((d) => start(d))
      .catch(showError);
  const label = r?.status === 'error' ? 'Retry review' : r?.status === 'done' ? (p.reviewOutdated ? 'Re-review (new commits)' : 'Review again') : 'Review';
  const items: MenuItem[] = [
    { key: 'review', label, hint: 'last-used account and model', disabled: running && 'A review is running', run: quick },
    { key: 'review-with', label: `${label} with…`, hint: 'choose account and model', disabled: running && 'A review is running', run: () => setPicker(true) },
    ...(r?.status === 'done' ? [{ key: 'open', label: 'Open review', run: () => navigate({ view: 'prReview', reviewId: r.id }) }] : []),
    'sep',
    { key: 'gh', label: 'Open on GitHub ↗', run: () => openOnGitHub(p) },
    ...muteItems(p),
    ...(r ? [{ key: 'log', label: 'Process log', run: () => navigate({ view: 'processes', focusId: r.id }) }] : []),
  ];
  return (
    <div className="actions small">
      <div className="act-status">
        {running ? (
          <RunningLine jobId={r.id} fallback="Reviewing" />
        ) : r?.status === 'done' ? (
          <LinkLine onClick={() => navigate({ view: 'prReview', reviewId: r.id })}>
            Review ready{r.postedAt ? ' · posted' : p.reviewOutdated ? ' · new commits since' : ''}
            {p.priorReviews > 0 ? ` (${p.priorReviews} prior)` : ''}
          </LinkLine>
        ) : r?.status === 'error' ? (
          <FailedLine what="Review" processId={r.id} error={r.errorText} />
        ) : (
          <div className="act-line muted">No review yet</div>
        )}
      </div>
      <div className="act-buttons">
        <ActionsMenu items={items} />
        {running && <JobStop jobId={r.id} />}
      </div>
      {picker && <ChoicePopover kind="review" title="Review with…" onStart={start} onClose={() => setPicker(false)} />}
    </div>
  );
}
