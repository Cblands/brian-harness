import { useCallback, useEffect, useRef, useState } from 'react';
import type { InvokeResponse } from '@shared/ipc';
import type { DraftReviewComment, PrReviewInfo, PrRow, ReviewEvent } from '@shared/types';
import { api, formatRelative, formatTime } from '../api';
import { useJob } from '../components/Jobs';
import { DiscussButton } from '../components/Discuss';
import { Markdown } from '../components/Markdown';
import { PrRunPage, RunProgress } from '../components/PrRunPage';
import { useData } from '../stores/data';
import { AutonomyHint, PendingProposal, canAct, confirmWrite, writeLabel } from './Autonomy';
import type { AutonomyLevel } from '@shared/autonomy';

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

  const job = useJob(data?.review.status === 'running' ? reviewId : null);
  if (!data) return <div className="page" />;
  const { review, pr, note, history, autonomy, proposal } = data;
  const account = accounts.find((a) => a.id === review.accountId);

  return (
    <PrRunPage
      onBack={() => navigate({ view: 'prs' })}
      actions={review.status !== 'running' && review.noteId && <DiscussButton kind="pr_review" refId={review.id} label="Discuss with the reviewer" />}
      pr={pr}
      fallbackTitle={note?.title ?? 'Review'}
      meta={
        <>
          <span>Drafted {formatTime(review.createdAt)}</span>
          {account && <span className="chip">{account.label}</span>}
          {review.modelId && <span className="chip">{review.modelId}</span>}
          {review.headSha && <span className="chip">at {review.headSha.slice(0, 7)}</span>}
          {pr && review.headSha && pr.headSha && pr.headSha !== review.headSha && <span className="chip warn">PR has new commits since this review</span>}
          {review.mode === 'agent' && (
            <span className="chip accent" title="Claude Code reviewed a read-only checkout of the PR head and could read code outside the diff">
              agent · read the repo
            </span>
          )}
          {review.mode === 'diff' && (
            <span className="chip" title="One model turn over the diff only">
              diff only
            </span>
          )}
          {review.coverage && (
            <span
              className={`chip${review.coverage.unread.length ? ' warn' : ' ok'}`}
              data-testid="review-coverage"
              title={
                review.coverage.inline
                  ? 'The whole diff was in the prompt'
                  : review.coverage.unread.length
                    ? `Not read: ${review.coverage.unread.join(', ')}`
                    : `Every changed source and test file's diff was read${review.coverage.followUp ? ' (after Brian sent the agent back for the ones it skipped)' : ''}`
              }
            >
              read {review.coverage.read} of {review.coverage.required} files{review.coverage.followUp ? ' · sent back once' : ''}
            </span>
          )}
          {review.truncated && <span className="chip warn">diff truncated</span>}
          <span>{review.postedAt ? 'Posted to GitHub' : 'Local draft · not posted to GitHub'}</span>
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
      {review.status === 'done' && <DraftPanel review={review} pr={pr} autonomy={autonomy} onPosted={load} />}
      {review.status === 'done' && <PendingProposal proposal={proposal} onDone={load} />}
      <div className="card" style={{ marginTop: 16 }}>
        {review.status === 'running' && <RunProgress card={false} text={job?.progress ?? 'Reviewing'} job={job} stopLabel="Stop review" />}
        {review.status === 'error' && (
          <div className={review.errorText === 'Stopped by you' ? 'muted' : 'error-text'}>
            {review.errorText === 'Stopped by you' ? 'Review stopped.' : `Review failed: ${review.errorText}`}
          </div>
        )}
        {note && <Markdown text={note.body} />}
      </div>
    </PrRunPage>
  );
}

const EVENT_LABEL: Record<ReviewEvent, string> = {
  COMMENT: 'Comment',
  APPROVE: 'Approve',
  REQUEST_CHANGES: 'Request changes',
  PENDING: 'Pending (finish on GitHub)',
};

const ANCHOR_NOTE: Record<DraftReviewComment['anchor'], string | null> = {
  line: null,
  file: 'line not in the diff: posted as a file comment',
  body: 'file not in this PR: added to the overall comment',
};

interface CommentDraft {
  checked: boolean;
  body: string;
}

/** The proposed GitHub review: editable overall comment, inline comments and event, then Post. */
function DraftPanel({ review, pr, autonomy, onPosted }: { review: PrReviewInfo; pr: PrRow | null; autonomy: AutonomyLevel; onPosted(): void }) {
  const { showError, notify } = useData();
  const writeEnabled = canAct(autonomy);
  const draft = review.draft;
  const [event, setEvent] = useState<ReviewEvent>(draft?.event ?? 'COMMENT');
  const [body, setBody] = useState(draft?.body ?? '');
  const [comments, setComments] = useState<Record<string, CommentDraft>>({});
  const [busy, setBusy] = useState(false);
  // Comments that repeat an open thread from an earlier review: posted as a reply there unless overridden.
  const [dups, setDups] = useState<Record<string, { threadId: string; path: string | null; line: number | null; body: string }>>({});
  const [asNew, setAsNew] = useState<Record<string, boolean>>({});
  useEffect(() => {
    setAsNew({});
    if (review.postedAt || !review.draft) return setDups({});
    api
      .invoke('threads:duplicates', { reviewId: review.id })
      .then(setDups)
      .catch(() => setDups({}));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- checks again only for another review or once it is posted
  }, [review.id, review.postedAt]);

  useEffect(() => {
    setEvent(review.draft?.event ?? 'COMMENT');
    setBody(review.draft?.body ?? '');
    setComments(Object.fromEntries((review.draft?.comments ?? []).map((c) => [c.id, { checked: true, body: c.body }])));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- resets the editor only when a different review is shown
  }, [review.id]);

  if (review.postedAt) {
    return (
      <div className="card row wrap" style={{ marginTop: 16 }}>
        <span style={{ color: 'var(--ok)' }}>
          ✓ Posted to GitHub as {EVENT_LABEL[review.postedEvent ?? 'COMMENT'].toLowerCase()} {formatRelative(review.postedAt)}
        </span>
        <button className="link" onClick={() => useData.getState().navigate({ view: 'prThreads', prId: review.prId })}>
          Follow-up threads →
        </button>
        {review.postedUrl && (
          <a href={review.postedUrl} target="_blank" rel="noreferrer">
            Open on GitHub ↗
          </a>
        )}
      </div>
    );
  }
  if (!draft) {
    return (
      <div className="card muted small" style={{ marginTop: 16 }}>
        This review was drafted before reviews could be posted. Re-review to get draft comments you can post.
      </div>
    );
  }

  const selected = draft.comments.filter((c) => comments[c.id]?.checked && comments[c.id]!.body.trim());
  const set = (id: string, patch: Partial<CommentDraft>) => setComments((cur) => ({ ...cur, [id]: { ...cur[id]!, ...patch } }));
  const moved = !!pr?.headSha && !!review.headSha && pr.headSha !== review.headSha;
  const post = () => {
    const what = `${EVENT_LABEL[event].toLowerCase()} review${selected.length ? ` with ${selected.length} comment${selected.length === 1 ? '' : 's'}` : ''}`;
    if (
      !confirmWrite(
        autonomy,
        `Post a ${what} on ${pr ? `${pr.repo}#${pr.number}` : 'this PR'} as you?${event === 'PENDING' ? '\n\nIt stays pending (visible only to you) until you submit it on GitHub.' : ''}`,
      )
    )
      return;
    setBusy(true);
    api
      .invoke('prs:postReview', {
        reviewId: review.id,
        event,
        body,
        comments: selected.map((c) => ({ id: c.id, body: comments[c.id]!.body, ...(dups[c.id] && !asNew[c.id] ? { replyTo: dups[c.id]!.threadId } : {}) })),
      })
      .then((r) => {
        notify(
          !r.executed
            ? 'Proposal added to the Inbox; nothing was posted'
            : event === 'PENDING'
              ? 'Pending review created on GitHub; submit it there'
              : 'Review posted to GitHub',
        );
        onPosted();
      })
      .catch(showError)
      .finally(() => setBusy(false));
  };

  return (
    <div className="card stack" style={{ marginTop: 16 }} data-testid="draft-review">
      <div className="row wrap">
        <strong>Proposed review</strong>
        <span className="muted small">Not posted · edit anything, untick what you don't want</span>
        <span className="spacer" />
        <select aria-label="Review type" value={event} disabled={busy} onChange={(e) => setEvent(e.target.value as ReviewEvent)}>
          {(Object.keys(EVENT_LABEL) as ReviewEvent[]).map((k) => (
            <option key={k} value={k}>
              {EVENT_LABEL[k]}
              {k === draft.event ? ' (recommended)' : ''}
            </option>
          ))}
        </select>
        {autonomy !== 'observe' && (
          <button className="primary" disabled={busy || (!body.trim() && selected.length === 0 && event !== 'APPROVE')} onClick={post}>
            {busy
              ? 'Posting…'
              : writeLabel(autonomy, `Post review${selected.length ? ` (${selected.length} comment${selected.length === 1 ? '' : 's'})` : ''}`)}
          </button>
        )}
        {!writeEnabled && <AutonomyHint kind="github.pr_review_post" level={autonomy} />}
      </div>
      {draft.parseError && (
        <div className="small" style={{ color: 'var(--warn)' }}>
          {draft.parseError}. You can still write an overall comment and post it.
        </div>
      )}
      {moved && (
        <div className="small" style={{ color: 'var(--warn)' }}>
          The PR has new commits since this review. Comments are placed on the reviewed commit and may show as outdated; consider Re-review.
        </div>
      )}
      <label className="stack small" style={{ gap: 4 }}>
        <span className="muted">Overall comment</span>
        <textarea
          rows={3}
          value={body}
          disabled={busy}
          placeholder={event === 'APPROVE' ? 'Overall comment (optional when approving)' : 'Overall comment (required to request changes)'}
          onChange={(e) => setBody(e.target.value)}
        />
      </label>
      {draft.comments.length === 0 && !draft.parseError && <span className="muted small">No inline comments: the review found nothing to flag.</span>}
      {draft.comments.map((c) => {
        const d = comments[c.id] ?? { checked: true, body: c.body };
        const note = ANCHOR_NOTE[c.anchor];
        return (
          <div key={c.id} className="action-row" data-comment={c.id}>
            <label className="row" style={{ alignItems: 'flex-start' }}>
              <input type="checkbox" disabled={busy} checked={d.checked} onChange={(e) => set(c.id, { checked: e.target.checked })} />
              <span className="stack" style={{ gap: 4, flex: 1, minWidth: 0 }}>
                <span className="row wrap small">
                  <strong>{c.id}</strong>
                  <code>
                    {c.path}
                    {c.line ? `:${c.side === 'LEFT' ? 'L' : ''}${c.line}` : ''}
                  </code>
                  {c.kind === 'question' && <span className="chip accent">question</span>}
                  {c.severity && (
                    <span className={`chip ${/blocker/i.test(c.severity) ? 'danger' : /should/i.test(c.severity) ? 'warn' : ''}`}>{c.severity}</span>
                  )}
                  {note && <span className="muted">{note}</span>}
                </span>
                <textarea rows={3} disabled={busy} value={d.body} onChange={(e) => set(c.id, { body: e.target.value })} />
                {dups[c.id] && (
                  <span className="row wrap small" data-testid="dup-note">
                    <span className="muted">
                      ↳ Matches the open thread on{' '}
                      <code>
                        {dups[c.id]!.path}
                        {dups[c.id]!.line ? `:${dups[c.id]!.line}` : ''}
                      </code>
                      : {asNew[c.id] ? 'will be posted as a new comment' : 'will be posted as a reply there instead'}
                    </span>
                    <label className="row">
                      <input type="checkbox" disabled={busy} checked={!!asNew[c.id]} onChange={(e) => setAsNew((x) => ({ ...x, [c.id]: e.target.checked }))} />{' '}
                      Post as a new comment
                    </label>
                  </span>
                )}
              </span>
            </label>
          </div>
        );
      })}
    </div>
  );
}
