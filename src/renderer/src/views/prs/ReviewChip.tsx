import { useEffect, useRef, useState } from 'react';
import type { PrListItem, PrReviewer, PrReviewers } from '@shared/types';
import { errorHint } from '@shared/errorHints';
import { api, formatRelative } from '../../api';

const DECISION_CHIP: Record<NonNullable<PrListItem['reviewDecision']>, { label: string; tone: string }> = {
  APPROVED: { label: 'approved', tone: 'ok' },
  CHANGES_REQUESTED: { label: 'changes requested', tone: 'danger' },
  REVIEW_REQUIRED: { label: 'pending', tone: 'warn' },
};

/** The review-decision chip; click it to see who approved, asked for changes, or is still requested. */
export function ReviewChip({ p }: { p: PrListItem }) {
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<PrReviewers | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [up, setUp] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);
  const toggle = () => {
    const next = !open;
    setOpen(next);
    if (!next) return;
    // Near the bottom of the window, open upward so the list isn't cut off.
    const rect = ref.current?.getBoundingClientRect();
    setUp(!!rect && window.innerHeight - rect.bottom < 280 && rect.top > 280);
    // Fetched fresh on every open: reviews change and it's one small GitHub call.
    setError(null);
    api
      .invoke('prs:reviewers', { prId: p.id })
      .then(setData)
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  };
  const chip = DECISION_CHIP[p.reviewDecision!];
  const people = (title: string, list: PrReviewer[], muted = false) =>
    list.length > 0 && (
      <div className="rv-group">
        <div className="rv-title">{title}</div>
        {list.map((r) => (
          <div key={r.login} className={`rv-row${muted ? ' muted' : ''}`}>
            <span className="rv-name">{r.login}</span>
            {r.isBot && <span className="chip">bot</span>}
            <span className="spacer" />
            {r.at && <span className="muted">{formatRelative(r.at)}</span>}
            {r.url && (
              <a href={r.url} target="_blank" rel="noreferrer" title="Open the review on GitHub">
                ↗
              </a>
            )}
          </div>
        ))}
      </div>
    );
  return (
    <span className="rv-wrap" ref={ref}>
      <button className={`chip ${chip.tone} chip-button`} aria-haspopup="dialog" aria-expanded={open} title="Who reviewed this PR" onClick={toggle}>
        {chip.label}
      </button>
      {open && (
        <div className={`rv-pop${up ? ' up' : ''}`} role="dialog" aria-label={`Reviewers of ${p.repo}#${p.number}`}>
          {error ? (
            <div className="small">
              <div className="error-text">{error}</div>
              {errorHint(error) && <div className="muted">{errorHint(error)}</div>}
            </div>
          ) : !data ? (
            <div className="muted small cursor">Loading reviewers</div>
          ) : (
            <>
              {people('Approved by', data.approved)}
              {people('Changes requested by', data.changesRequested)}
              {data.requested.length > 0 && (
                <div className="rv-group">
                  <div className="rv-title">Waiting on</div>
                  {data.requested.map((q) => (
                    <div key={q.name} className="rv-row">
                      <span className="rv-name">{q.name}</span>
                      {q.team && <span className="chip">team</span>}
                    </div>
                  ))}
                </div>
              )}
              {people('Dismissed', data.dismissed, true)}
              {!data.approved.length && !data.changesRequested.length && !data.requested.length && !data.dismissed.length && (
                <div className="muted small">No reviews yet, and nobody is requested.</div>
              )}
              <div className="muted rv-foot">Latest review per person with write access (the ones that count toward approval).</div>
            </>
          )}
        </div>
      )}
    </span>
  );
}
