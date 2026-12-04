import { useCallback, useEffect, useRef, useState } from 'react';
import type { PrThreadsView, ThreadVerdict, TrackedThread } from '@shared/reviewThreads';
import { api, formatRelative, formatTime } from '../api';
import { DiscussButton } from '../components/Discuss';
import { Markdown } from '../components/Markdown';
import { levelOf, useData } from '../stores/data';
import { AutonomyHint, confirmWrite, writeLabel } from './Autonomy';

const VERDICT: Record<ThreadVerdict, { label: string; tone: '' | 'ok' | 'warn' }> = {
  fixed: { label: 'fixed', tone: 'ok' },
  not_fixed: { label: 'not fixed', tone: 'warn' },
  partly: { label: 'partly fixed', tone: 'warn' },
  pushback: { label: 'pushback', tone: 'warn' },
  question: { label: 'question', tone: '' },
  later: { label: 'deferred', tone: '' },
  thanks: { label: 'acknowledged', tone: '' },
};

const where = (t: Pick<TrackedThread, 'path' | 'line'>) => `${t.path ?? 'general'}${t.line ? `:${t.line}` : ''}`;

/**
 * Review follow-up for one PR: the threads from my posted reviews. Needs you (with Brian's verdict
 * and a draft reply), waiting on the author, and settled (collapsed). Batch post and resolve;
 * j/k move, Enter posts the focused draft, e edits it, s skips.
 */
export function PrThreadsView({ prId }: { prId: string }) {
  const { navigate, showError, notify, taskTypes } = useData();
  const [v, setV] = useState<PrThreadsView | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [focus, setFocus] = useState(0);
  const [showSettled, setShowSettled] = useState(false);
  const refs = useRef<Record<string, HTMLTextAreaElement | null>>({});

  const load = useCallback(
    () =>
      api
        .invoke('threads:view', { prId })
        .then((x) => {
          setV(x);
          setDrafts((cur) => Object.fromEntries(x.threads.map((t) => [t.id, cur[t.id] ?? t.draft ?? ''])));
        })
        .catch(showError),
    [prId, showError],
  );
  useEffect(() => {
    void load();
    return api.on('prs:changed', () => void load());
  }, [load]);

  const replyLevel = levelOf(taskTypes, 'github.thread_reply');
  const resolveLevel = levelOf(taskTypes, 'github.thread_resolve');
  const approveLevel = levelOf(taskTypes, 'github.pr_approve');
  const needs = (v?.threads ?? []).filter((t) => t.state === 'needs_you');
  const waiting = (v?.threads ?? []).filter((t) => t.state === 'waiting');
  const settled = (v?.threads ?? []).filter((t) => t.state === 'resolved' || t.state === 'skipped');
  const postable = needs.filter((t) => (drafts[t.id] ?? '').trim());
  const resolvable = needs.filter((t) => t.suggestResolve && !t.isResolved);
  const ref = v?.pr ? `${v.pr.repo}#${v.pr.number}` : prId;

  const act = (p: Promise<unknown>, done?: string) => {
    setBusy(true);
    return p
      .then(() => {
        if (done) notify(done);
        return load();
      })
      .catch(showError)
      .finally(() => setBusy(false));
  };
  const post = (ts: TrackedThread[]) => {
    const items = ts.map((t) => ({ id: t.id, body: (drafts[t.id] ?? '').trim() })).filter((x) => x.body);
    if (!items.length || !confirmWrite(replyLevel, `Post ${items.length} repl${items.length === 1 ? 'y' : 'ies'} on ${ref} as you?`)) return;
    void act(api.invoke('threads:post', { items }), `Posted ${items.length} repl${items.length === 1 ? 'y' : 'ies'}`);
  };
  const resolve = (ts: TrackedThread[]) => {
    if (
      !ts.length ||
      !confirmWrite(
        resolveLevel === 'act_and_report' ? 'act_with_approval' : resolveLevel,
        `Resolve ${ts.length} thread${ts.length === 1 ? '' : 's'} on ${ref}?`,
      )
    )
      return;
    void act(api.invoke('threads:resolve', { ids: ts.map((t) => t.id) }), `Resolved ${ts.length} thread${ts.length === 1 ? '' : 's'}`);
  };
  const skip = (t: TrackedThread, skipped = true) => void act(api.invoke('threads:skip', { id: t.id, skipped }));
  const saveDraft = (t: TrackedThread) => {
    const next = (drafts[t.id] ?? '').trim();
    if (next !== (t.draft ?? '')) void api.invoke('threads:setDraft', { id: t.id, draft: next || null }).catch(showError);
  };

  // Keyboard: j/k move between the threads that need me, Enter posts, e edits, s skips.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLInputElement;
      if (typing || busy || !needs.length) return;
      const cur = needs[Math.min(focus, needs.length - 1)]!;
      if (e.key === 'j') setFocus((f) => Math.min(needs.length - 1, f + 1));
      else if (e.key === 'k') setFocus((f) => Math.max(0, f - 1));
      else if (e.key === 'e') {
        e.preventDefault();
        refs.current[cur.id]?.focus();
      } else if (e.key === 's') skip(cur);
      else if (e.key === 'Enter' && (drafts[cur.id] ?? '').trim()) post([cur]);
      else return;
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  if (!v) return null;
  const w = v.watch;
  const status = v.checking
    ? 'checking now…'
    : v.checkAfter
      ? `new commits: checking after ${formatTime(v.checkAfter)} (once the pushing stops)`
      : w?.lastCheckedAt
        ? `last checked ${formatRelative(w.lastCheckedAt)}`
        : 'not checked yet';

  const card = (t: TrackedThread, i: number | null) => {
    const verdict = t.verdict ? VERDICT[t.verdict] : null;
    const recent = t.comments.slice(-3);
    const hidden = t.comments.length - recent.length;
    const focused = i !== null && i === Math.min(focus, needs.length - 1);
    return (
      <div key={t.id} className={`card stack small${focused ? ' focused' : ''}`} data-thread={t.id} onClick={() => i !== null && setFocus(i)}>
        <div className="row wrap">
          <code>{where(t)}</code>
          {verdict && <span className={`chip${verdict.tone ? ` ${verdict.tone}` : ''}`}>{verdict.label}</span>}
          {t.state === 'resolved' && (
            <span className="chip ok">resolved{t.resolvedBy === 'brian' ? ' (verified fix)' : t.resolvedBy === 'author' ? ' by the author' : ''}</span>
          )}
          {t.state === 'skipped' && <span className="chip">skipped</span>}
          {t.state === 'waiting' && <span className="chip">waiting on the author</span>}
          <span className="spacer" />
          <button className="link small" onClick={() => navigate({ view: 'prReview', reviewId: t.reviewId })}>
            From your review
          </button>
          {t.comments[0]?.url && (
            <a className="small" href={t.comments[0].url} target="_blank" rel="noreferrer">
              GitHub ↗
            </a>
          )}
        </div>
        {!t.threadId && <span className="muted">Not on GitHub yet (posted pending, or still being matched).</span>}
        <div className="stack thread-msgs">
          {hidden > 0 && <span className="muted">… {hidden} earlier</span>}
          {(recent.length ? recent : [{ author: 'you', body: t.body, createdAt: t.createdAt, url: null }]).map((c, k) => (
            <div key={k} className="thread-msg">
              <strong>{c.author ?? 'unknown'}</strong> <span className="muted">{formatRelative(c.createdAt)}</span>
              <Markdown text={c.body} />
            </div>
          ))}
        </div>
        {t.note && (
          <div className="brian-line">
            <strong>Brian:</strong> {t.note}
          </div>
        )}
        {t.state === 'needs_you' && (t.draft !== null || ['not_fixed', 'partly', 'pushback', 'question'].includes(t.verdict ?? '')) && (
          <textarea
            ref={(el) => {
              refs.current[t.id] = el;
            }}
            rows={3}
            aria-label={`Reply on ${where(t)}`}
            placeholder="Reply to post…"
            value={drafts[t.id] ?? ''}
            disabled={busy}
            onChange={(e) => setDrafts((d) => ({ ...d, [t.id]: e.target.value }))}
            onBlur={() => saveDraft(t)}
          />
        )}
        <div className="row wrap">
          {t.state === 'needs_you' && (drafts[t.id] ?? '').trim() && replyLevel !== 'observe' && (
            <button className="primary" disabled={busy} onClick={() => post([t])}>
              {writeLabel(replyLevel, 'Post reply')}
            </button>
          )}
          {(t.state === 'needs_you' || t.state === 'waiting') && t.threadId && !t.isResolved && resolveLevel !== 'observe' && (
            <button className={t.suggestResolve ? 'primary' : ''} disabled={busy} onClick={() => resolve([t])}>
              Resolve
            </button>
          )}
          {(t.state === 'needs_you' || t.state === 'waiting') && (
            <button disabled={busy} onClick={() => skip(t)}>
              Skip
            </button>
          )}
          {t.state === 'skipped' && (
            <button disabled={busy} onClick={() => skip(t, false)}>
              Follow again
            </button>
          )}
          <DiscussButton kind="thread" refId={t.id} />
        </div>
      </div>
    );
  };

  return (
    <div className="page" data-testid="pr-threads">
      <div className="row">
        <button className="link" onClick={() => navigate({ view: 'prs', prId })}>
          ← Pull requests
        </button>
        <span className="spacer" />
        {v.threads.length > 0 && (
          <button className="link" onClick={() => navigate({ view: 'prReview', reviewId: v.threads[v.threads.length - 1]!.reviewId })}>
            From your review
          </button>
        )}
      </div>
      <h1 style={{ marginTop: 8 }}>
        {v.pr ? (
          <a href={v.pr.url} target="_blank" rel="noreferrer">
            {ref}
          </a>
        ) : (
          ref
        )}{' '}
        <span className="muted">{v.pr?.title}</span>
      </h1>
      <div className="row wrap small">
        <strong>Threads from your review</strong>
        <span className="muted">
          {needs.length} need you · {waiting.length} waiting · {settled.length} settled · {status}
        </span>
        {w?.lastError && <span className="error-text">{w.lastError}</span>}
        <span className="spacer" />
        <button disabled={busy || v.checking} onClick={() => void act(api.invoke('threads:checkNow', { prId }), 'Checked the threads')}>
          {v.checking ? 'Checking…' : 'Check now'}
        </button>
        {postable.length > 0 && replyLevel !== 'observe' && (
          <button className="primary" disabled={busy} onClick={() => post(postable)}>
            {writeLabel(replyLevel, `Post ${postable.length} repl${postable.length === 1 ? 'y' : 'ies'}`)}
          </button>
        )}
        {resolvable.length > 0 && resolveLevel !== 'observe' && (
          <button disabled={busy} onClick={() => resolve(resolvable)}>
            Resolve {resolvable.length}
          </button>
        )}
      </div>
      {replyLevel === 'observe' && <AutonomyHint kind="github.thread_reply" level={replyLevel} />}
      {v.readyToApprove && (
        <div className="card row wrap" data-testid="ready-to-approve">
          <strong>Every thread from your review is settled.</strong>
          <span className="muted">Approve the PR?</span>
          <span className="spacer" />
          {approveLevel !== 'observe' ? (
            <button
              className="primary"
              disabled={busy}
              onClick={() =>
                confirmWrite(approveLevel, `Approve ${ref} as you, with no comment?`) && void act(api.invoke('threads:approve', { prId }), `Approved ${ref}`)
              }
            >
              {writeLabel(approveLevel, 'Approve')}
            </button>
          ) : (
            <AutonomyHint kind="github.pr_approve" level={approveLevel} />
          )}
        </div>
      )}
      {v.suggestReReview && (
        <div className="card row wrap">
          <span>
            {(w?.outsideChanges ?? 0).toLocaleString()} lines changed outside your threads since your review: a fresh review of the new commits may be worth it.
          </span>
          <span className="spacer" />
          <button onClick={() => navigate({ view: 'prs', prId })}>Re-review from the PR list</button>
        </div>
      )}
      <h2>Needs you ({needs.length})</h2>
      {needs.length ? needs.map((t, i) => card(t, i)) : <span className="muted small">Nothing needs you.</span>}
      <h2>Waiting on the author ({waiting.length})</h2>
      {waiting.length ? waiting.map((t) => card(t, null)) : <span className="muted small">None.</span>}
      <h2>
        <button className="link" onClick={() => setShowSettled((x) => !x)}>
          {showSettled ? '▾' : '▸'} Settled ({settled.length})
        </button>
      </h2>
      {showSettled && settled.map((t) => card(t, null))}
    </div>
  );
}
