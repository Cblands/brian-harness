import { useCallback, useEffect, useState } from 'react';
import type { InvokeResponse } from '@shared/ipc';
import { buildFixPrompt } from '@shared/agentPrompt';
import type { CommentAction, CommentActionKind, PrCommentReview, PrRow } from '@shared/types';
import { api, formatTime } from '../api';
import { StopButton, useActionsJob, useJob } from '../components/Jobs';
import { DiscussButton } from '../components/Discuss';
import { Markdown } from '../components/Markdown';
import { PrRunPage, RunProgress } from '../components/PrRunPage';
import { useData } from '../stores/data';
import { AutonomyHint, PendingProposal, canAct, confirmWrite, writeLabel } from './Autonomy';

type Loaded = InvokeResponse<'prs:getCommentReview'>;

const KIND_LABEL: Record<CommentActionKind, string> = {
  reply: 'Reply',
  reply_and_resolve: 'Reply and resolve',
  resolve: 'Resolve',
  change_code: 'Code change (reply only)',
  none: 'No action',
};

interface Draft {
  checked: boolean;
  kind: CommentActionKind;
  reply: string;
}

const defaultChecked = (a: CommentAction) => a.status !== 'done' && a.kind !== 'none' && a.kind !== 'change_code';

/**
 * A comment review of one of my PRs: recommended actions I can edit and approve (then
 * performed on GitHub), followed by the full findings doc.
 */
export function PrCommentReviewView({ id }: { id: string }) {
  const { showError, notify, navigate, accounts } = useData();
  const [data, setData] = useState<Loaded | null>(null);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    api
      .invoke('prs:getCommentReview', { id })
      .then((d) => {
        setData(d);
        setDrafts((cur) => {
          const next = { ...cur };
          for (const a of d.review.actions) {
            // Keep the user's edits; reset rows that just finished.
            if (!next[a.threadId] || a.status === 'done') next[a.threadId] = { checked: defaultChecked(a), kind: a.kind, reply: a.reply };
          }
          return next;
        });
      })
      .catch(showError);
  }, [id, showError]);

  useEffect(() => {
    load();
    return api.on('prs:changed', load);
  }, [load]);

  const job = useJob(data?.review.status === 'running' ? id : null);
  const posting = useActionsJob(id);
  if (!data) return <div className="page" />;
  const { review, pr, note, autonomy, proposal } = data;
  const writeEnabled = canAct(autonomy);
  const account = accounts.find((a) => a.id === review.accountId);
  const selected = review.actions.filter((a) => a.status !== 'done' && drafts[a.threadId]?.checked && drafts[a.threadId]?.kind !== 'none');
  const set = (threadId: string, patch: Partial<Draft>) => setDrafts((d) => ({ ...d, [threadId]: { ...d[threadId]!, ...patch } }));

  const perform = () => {
    const actions = selected.map((a) => ({ threadId: a.threadId, kind: drafts[a.threadId]!.kind, reply: drafts[a.threadId]!.reply }));
    const posts = actions.filter((a) => a.reply.trim() && a.kind !== 'resolve').length;
    const resolves = actions.filter((a) => a.kind === 'resolve' || a.kind === 'reply_and_resolve').length;
    if (!confirmWrite(autonomy, `Post ${posts} repl${posts === 1 ? 'y' : 'ies'} and resolve ${resolves} thread${resolves === 1 ? '' : 's'} on GitHub as you?`))
      return;
    setBusy(true);
    api
      .invoke('prs:performCommentActions', { id, actions })
      .then((r) => {
        const failed = r.review.actions.filter((a) => a.status === 'failed').length;
        notify(
          !r.executed
            ? 'Proposal added to the Inbox; nothing was posted'
            : failed
              ? `${failed} action(s) failed; see below`
              : 'Done: actions performed on GitHub',
        );
        load();
      })
      .catch(showError)
      .finally(() => setBusy(false));
  };

  const threadUrl = (threadId: string) => review.threads.find((t) => t.id === threadId)?.comments[0]?.url ?? pr?.url;
  const threadOf = (threadId: string) => review.threads.find((t) => t.id === threadId);

  return (
    <PrRunPage
      onBack={() => navigate({ view: 'prs', prId: review.prId })}
      actions={review.status === 'done' && review.noteId && <DiscussButton kind="comment_review" refId={review.id} label="Discuss with the agent" />}
      pr={pr}
      titlePrefix="Comments on "
      fallbackTitle={note?.title ?? 'Comment review'}
      meta={
        <>
          <span>Drafted {formatTime(review.createdAt)}</span>
          {account && <span className="chip">{account.label}</span>}
          {review.modelId && <span className="chip">{review.modelId}</span>}
          <span>
            {review.threads.length} unresolved thread{review.threads.length === 1 ? '' : 's'} at the time
          </span>
        </>
      }
    >
      {review.status === 'running' && <RunProgress card text={job?.progress ?? 'Reviewing comments'} job={job} stopLabel="Stop review" />}
      {review.status === 'error' && !note && (
        <div className={`card ${review.errorText === 'Stopped by you' ? 'muted' : 'error-text'}`} style={{ marginTop: 16 }}>
          {review.errorText === 'Stopped by you' ? 'Comment review stopped.' : `Comment review failed: ${review.errorText}`}
        </div>
      )}

      {review.status === 'done' && <PendingProposal proposal={proposal} onDone={load} />}
      {review.status === 'done' && (
        <div className="card stack" style={{ marginTop: 16 }}>
          <div className="row">
            <strong>Actions</strong>
            <span className="spacer" />
            {posting && <StopButton job={posting} label="Stop posting" />}
            {autonomy !== 'observe' && (
              <button className="primary" disabled={busy || selected.length === 0} onClick={perform}>
                {busy ? 'Performing…' : writeLabel(autonomy, `Perform ${selected.length} action${selected.length === 1 ? '' : 's'}`)}
              </button>
            )}
            {!writeEnabled && <AutonomyHint kind="github.comment_actions" level={autonomy} />}
          </div>
          {review.errorText && (
            <div className="small" style={{ color: 'var(--warn)' }}>
              {review.errorText}; pick actions by hand below.
            </div>
          )}
          <span className="muted small">
            Replies are posted as you. Code changes are not made for you: those rows post only their reply and leave the thread open.
          </span>
          {review.actions.map((a) => {
            const d = drafts[a.threadId] ?? { checked: false, kind: a.kind, reply: a.reply };
            const t = threadOf(a.threadId);
            const done = a.status === 'done';
            const needsReply = d.kind !== 'resolve' && d.kind !== 'none';
            return (
              <div key={a.threadId} className="action-row" data-thread={a.label}>
                <label className="row" style={{ alignItems: 'flex-start' }}>
                  <input type="checkbox" disabled={done} checked={done || d.checked} onChange={(e) => set(a.threadId, { checked: e.target.checked })} />
                  <span className="stack" style={{ gap: 4, flex: 1, minWidth: 0 }}>
                    <span className="row wrap small">
                      <strong>{a.label}</strong>
                      <a href={threadUrl(a.threadId)} target="_blank" rel="noreferrer" className="muted">
                        {t?.path ?? 'general'}
                        {t?.line ? `:${t.line}` : ''}
                      </a>
                      {t?.isOutdated && <span className="chip">outdated</span>}
                      <span className="muted">
                        {t?.comments[0]?.author}: “{(t?.comments[0]?.body ?? '').slice(0, 120)}”
                      </span>
                    </span>
                    <span className="row wrap small">
                      <select disabled={done} value={d.kind} onChange={(e) => set(a.threadId, { kind: e.target.value as CommentActionKind })}>
                        {(Object.keys(KIND_LABEL) as CommentActionKind[]).map((k) => (
                          <option key={k} value={k}>
                            {KIND_LABEL[k]}
                          </option>
                        ))}
                      </select>
                      <span className="muted">{a.rationale}</span>
                    </span>
                    {needsReply && (
                      <textarea
                        rows={2}
                        disabled={done}
                        value={d.reply}
                        placeholder="Reply text"
                        onChange={(e) => set(a.threadId, { reply: e.target.value })}
                      />
                    )}
                    {a.status === 'done' && (
                      <span className="small" style={{ color: 'var(--ok)' }}>
                        ✓{' '}
                        {a.result?.startsWith('http') ? (
                          <a href={a.result} target="_blank" rel="noreferrer">
                            posted
                          </a>
                        ) : (
                          a.result
                        )}
                      </span>
                    )}
                    {a.status === 'failed' && (
                      <span className="small" style={{ color: 'var(--danger)' }}>
                        Failed: {a.result}
                      </span>
                    )}
                    {a.status === 'skipped' && <span className="small muted">Skipped: {a.result}</span>}
                  </span>
                </label>
              </div>
            );
          })}
        </div>
      )}

      {review.status === 'done' && pr && review.threads.length > 0 && <FixPromptCard review={review} pr={pr} drafts={drafts} />}

      {note && (
        <div className="card" style={{ marginTop: 16 }}>
          <Markdown text={note.body} />
        </div>
      )}
    </PrRunPage>
  );
}

/**
 * A prompt to paste into a coding agent working in your own checkout: validate each comment
 * and make the code changes. Built from this review (with your edits above), no model call.
 */
function FixPromptCard({ review, pr, drafts }: { review: PrCommentReview; pr: PrRow; drafts: Record<string, Draft> }) {
  const { notify, showError } = useData();
  const [scope, setScope] = useState<'open' | 'code'>('open');
  const items = review.actions
    .map((a) => {
      const thread = review.threads.find((t) => t.id === a.threadId);
      const d = drafts[a.threadId];
      return thread ? { label: a.label, thread, kind: d?.kind ?? a.kind, rationale: a.rationale, reply: d?.reply ?? a.reply, done: a.status === 'done' } : null;
    })
    .filter((x): x is NonNullable<typeof x> => !!x);
  const open = items.filter((x) => !x.done || x.kind === 'change_code');
  const code = open.filter((x) => x.kind === 'change_code');
  const chosen = scope === 'code' ? code : open;
  const prompt = chosen.length ? buildFixPrompt(pr, chosen) : '';
  return (
    <div className="card stack" style={{ marginTop: 16 }} data-testid="fix-prompt">
      <div className="row wrap">
        <strong>Prompt for your coding agent</strong>
        <span className="muted small">Paste into Claude Code (or any agent) in your checkout to validate the comments and make the code changes.</span>
        <span className="spacer" />
        <select aria-label="Threads in the prompt" value={scope} onChange={(e) => setScope(e.target.value as 'open' | 'code')}>
          <option value="open">All open threads ({open.length})</option>
          <option value="code">Code changes only ({code.length})</option>
        </select>
        <button
          className="primary"
          disabled={!prompt}
          onClick={() =>
            navigator.clipboard
              .writeText(prompt)
              .then(() => notify(`Copied: prompt for ${chosen.length} thread${chosen.length === 1 ? '' : 's'}`))
              .catch(showError)
          }
        >
          Copy prompt
        </button>
      </div>
      {prompt ? (
        <details>
          <summary className="small muted">Preview ({prompt.length.toLocaleString('en-US')} characters)</summary>
          <pre className="prompt-preview">{prompt}</pre>
        </details>
      ) : (
        <span className="muted small">{scope === 'code' ? 'No thread is marked as a code change.' : 'No open threads.'}</span>
      )}
    </div>
  );
}
