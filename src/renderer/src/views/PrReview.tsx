import { useCallback, useEffect, useRef, useState } from 'react';
import type { InvokeResponse } from '@shared/ipc';
import { api, formatRelative, formatTime } from '../api';
import { Markdown } from '../components/Markdown';
import { PrRunPage, RunProgress } from '../components/PrRunPage';
import { useData } from '../stores/data';

type Loaded = InvokeResponse<'prs:getReview'>;

/** Reads a locally drafted PR review (a brain note) with a link back to the PR. */
export function PrReviewView({ reviewId }: { reviewId: string }) {
  const { showError, navigate, accounts } = useData();
  const [data, setData] = useState<Loaded | null>(null);
  const opened = useRef<string | null>(null);

  const load = useCallback(() => {
    // Count one pr_review_opened per time the reader is opened on a finished review.
    const markOpened = opened.current !== reviewId;
    api
      .invoke('prs:getReview', { reviewId, markOpened })
      .then((d) => {
        if (d.review.status === 'done') opened.current = reviewId;
        setData(d);
      })
      .catch(showError);
  }, [reviewId, showError]);

  useEffect(() => {
    load();
    return api.on('prs:changed', load);
  }, [load]);

  if (!data) return <div className="page" />;
  const { review, pr, note, history } = data;
  const account = accounts.find((a) => a.id === review.accountId);

  return (
    <PrRunPage
      onBack={() => navigate({ view: 'prs' })}
      pr={pr}
      fallbackTitle={note?.title ?? 'Review'}
      meta={
        <>
          <span>Drafted {formatTime(review.createdAt)}</span>
          {account && <span className="chip">{account.label}</span>}
          {review.modelId && <span className="chip">{review.modelId}</span>}
          {review.headSha && <span className="chip">at {review.headSha.slice(0, 7)}</span>}
          {pr && review.headSha && pr.headSha && pr.headSha !== review.headSha && <span className="chip warn">PR has new commits since this review</span>}
          {review.truncated && <span className="chip warn">diff truncated</span>}
          <span>Local draft · not posted to GitHub</span>
        </>
      }
    >
      {history.length > 1 && (
        <div className="row wrap small" style={{ marginTop: 8 }}>
          <span className="muted">Reviews:</span>
          {history.map((h, i) => (
            <button key={h.id} className={`link${h.id === review.id ? ' strong' : ''}`} onClick={() => navigate({ view: 'prReview', reviewId: h.id })}>
              #{history.length - i} {formatRelative(h.createdAt)}
              {h.status !== 'done' ? ` (${h.status})` : ''}
            </button>
          ))}
        </div>
      )}
      <div className="card" style={{ marginTop: 16 }}>
        {review.status === 'running' && <RunProgress text="Reviewing" />}
        {review.status === 'error' && <div className="error-text">{`Review failed: ${review.errorText}`}</div>}
        {note && <Markdown text={note.body} />}
      </div>
    </PrRunPage>
  );
}
