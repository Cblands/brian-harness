import { useCallback, useEffect, useRef, useState } from 'react';
import { issueRef, issueWorkRunning, parseIssueRef, type IssueStub, type IssueWorkDetail, type IssueWorkStatus } from '@shared/issues';
import type { BrainNote } from '@shared/types';
import { api, formatRelative, formatUsd } from '../api';
import { Markdown } from '../components/Markdown';
import { useIpcQuery } from '../hooks/useIpcQuery';
import { levelOf, useData } from '../stores/data';
import { approveProposal } from './Autonomy';

const STATUS_LABEL: Record<IssueWorkStatus, string> = {
  planning: 'planning…',
  planned: 'plan ready',
  no_plan: 'no plan',
  implementing: 'implementing…',
  committed: 'PR waiting for approval',
  opened: 'PR open',
  no_change: 'no change',
  failed: 'failed',
  stopped: 'stopped',
};
const STATUS_CLASS: Partial<Record<IssueWorkStatus, string>> = { planned: ' accent', committed: ' accent', opened: ' ok', failed: ' warn', no_plan: ' warn' };

function StatusChip({ status }: { status: IssueWorkStatus }) {
  return (
    <span className={`chip${STATUS_CLASS[status] ?? ''}`} data-testid="issue-status">
      {STATUS_LABEL[status]}
    </span>
  );
}

/** Issues: the issues assigned to me, and the code work started from them. */
export function IssuesView({ focusId }: { focusId?: string }) {
  const { showError, navigate, taskTypes } = useData('showError', 'navigate', 'taskTypes');
  const { data: work } = useIpcQuery('issues:list', { on: 'issues:changed', initial: [], onError: showError });
  const [assigned, setAssigned] = useState<IssueStub[] | null>(null);
  const [assignedError, setAssignedError] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [link, setLink] = useState('');
  const [starting, setStarting] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(focusId ?? null);
  useEffect(() => {
    if (focusId) setSelected(focusId);
  }, [focusId]);
  // GitHub is asked when the tab opens and on Refresh, not on every change to the work below.
  const ask = useCallback(() => {
    setAsking(true);
    api
      .invoke('issues:assigned')
      .then((list) => {
        setAssigned(list);
        setAssignedError(null);
      })
      .catch((e: unknown) => setAssignedError(e instanceof Error ? e.message : String(e)))
      .finally(() => setAsking(false));
  }, []);
  useEffect(ask, [ask]);

  const start = (ref: { repo: string; number: number }) => {
    setStarting(issueRef(ref));
    api
      .invoke('issues:start', ref)
      .then((w) => {
        setSelected(w.id);
        setLink('');
      })
      .catch(showError)
      .finally(() => setStarting(null));
  };
  const named = parseIssueRef(link);
  const latest = (i: { repo: string; number: number }) => work.find((w) => w.repo.toLowerCase() === i.repo.toLowerCase() && w.number === i.number) ?? null;
  const canOpen = levelOf(taskTypes, 'github.open_pr') !== 'observe';

  return (
    <div className="page" data-testid="issues-view">
      <div className="row" style={{ marginBottom: 12 }}>
        <h1 style={{ margin: 0 }}>Issues</h1>
        <span className="spacer" />
        <button onClick={ask} disabled={asking}>
          {asking ? 'Asking GitHub…' : 'Refresh'}
        </button>
      </div>
      <div className="muted small">
        A read-only agent plans the change from the issue. On your go a coding agent makes it in a fresh checkout, the repo&apos;s tests run, Brian commits as
        you, and a draft PR waits for your approval. Nothing reaches GitHub before you approve it.{' '}
        <button className="link small" onClick={() => navigate({ view: 'settings', tab: 'repos' })}>
          Settings › Repos…
        </button>
      </div>
      {!canOpen && (
        <div className="card small" data-testid="issues-observe" style={{ marginTop: 12 }}>
          <code>github.open_pr</code> is at Observe, so a plan can be made but not implemented.{' '}
          <button className="link small" onClick={() => navigate({ view: 'settings', tab: 'autonomy' })}>
            Settings › Autonomy…
          </button>
        </div>
      )}
      <form
        className="row"
        style={{ margin: '12px 0' }}
        onSubmit={(e) => {
          e.preventDefault();
          if (named) start(named);
        }}
      >
        <input
          aria-label="Issue link"
          placeholder="Paste an issue link, or owner/repo#12"
          value={link}
          onChange={(e) => setLink(e.target.value)}
          style={{ flex: 1 }}
        />
        <button
          className="primary"
          type="submit"
          disabled={!named || starting !== null}
          title="A read-only agent reads the issue and the code and plans the change"
        >
          {starting ? 'Reading the issue…' : 'Plan it'}
        </button>
      </form>
      {link.trim() && !named && <div className="error-text small">Not an issue link: use https://github.com/owner/repo/issues/12 or owner/repo#12.</div>}

      <section className="stack small" data-testid="issues-assigned" style={{ marginTop: 16 }}>
        <strong>Assigned to you</strong>
        {assignedError && <span className="error-text">{assignedError}</span>}
        {assigned && assigned.length === 0 && !assignedError && (
          <span className="muted">No open issues are assigned to you in the repositories of Settings › Repos.</span>
        )}
        {assigned && assigned.length > 0 && (
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th style={{ width: 170 }}>Issue</th>
                  <th>Title</th>
                  <th style={{ width: 90 }}>Updated</th>
                  <th style={{ width: 200 }}>Work</th>
                </tr>
              </thead>
              <tbody>
                {assigned.map((i) => {
                  const w = latest(i);
                  return (
                    <tr key={issueRef(i)} data-issue={issueRef(i)}>
                      <td className="small">
                        <a href={i.url} target="_blank" rel="noreferrer">
                          {issueRef(i)}
                        </a>
                      </td>
                      <td>
                        {i.title}
                        {i.labels.map((l) => (
                          <span key={l} className="chip" style={{ marginLeft: 6 }}>
                            {l}
                          </span>
                        ))}
                      </td>
                      <td className="small muted">{formatRelative(i.updatedAt)}</td>
                      <td>
                        {w ? (
                          <button className="link" onClick={() => setSelected(w.id)}>
                            <StatusChip status={w.status} />
                          </button>
                        ) : (
                          <button disabled={starting !== null} onClick={() => start(i)}>
                            {starting === issueRef(i) ? 'Reading…' : 'Plan it'}
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="stack small" data-testid="issues-work" style={{ marginTop: 20 }}>
        <strong>Work</strong>
        {work.length === 0 ? (
          <span className="muted">Nothing started yet.</span>
        ) : (
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th style={{ width: 170 }}>Issue</th>
                  <th>Title</th>
                  <th style={{ width: 190 }}>Status</th>
                  <th style={{ width: 70 }}>Cost</th>
                  <th style={{ width: 90 }}>Started</th>
                </tr>
              </thead>
              <tbody>
                {work.map((w) => (
                  <tr
                    key={w.id}
                    data-work={issueRef(w)}
                    className={w.id === selected ? 'highlight' : ''}
                    onClick={() => setSelected(w.id === selected ? null : w.id)}
                    style={{ cursor: 'pointer' }}
                  >
                    <td className="small">{issueRef(w)}</td>
                    <td>{w.plan?.title || w.issue.title}</td>
                    <td>
                      <StatusChip status={w.status} />
                    </td>
                    <td className="small muted">{w.costUsd ? formatUsd(w.costUsd) : '—'}</td>
                    <td className="small muted">{formatRelative(w.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {selected && <WorkDrawer id={selected} canOpen={canOpen} onClose={() => setSelected(null)} onStartAgain={start} />}
    </div>
  );
}

/** One piece of work: the issue, the plan, what was committed, and the pull request that waits or was opened. */
function WorkDrawer({
  id,
  canOpen,
  onClose,
  onStartAgain,
}: {
  id: string;
  canOpen: boolean;
  onClose(): void;
  onStartAgain(ref: { repo: string; number: number }): void;
}) {
  const { showError, navigate, taskTypes } = useData('showError', 'navigate', 'taskTypes');
  const [d, setD] = useState<IssueWorkDetail | null>(null);
  const [plan, setPlan] = useState<BrainNote | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const loaded = d?.work.id === id;
  useEffect(() => {
    box.current?.scrollIntoView?.({ block: 'start', behavior: 'smooth' });
  }, [id, loaded]);
  const load = useCallback(() => {
    api.invoke('issues:get', { id }).then(setD).catch(showError);
  }, [id, showError]);
  useEffect(() => {
    load();
    const offs = [api.on('issues:changed', load), api.on('inbox:changed', load)];
    return () => offs.forEach((off) => off());
  }, [load]);
  const planNoteId = d?.work.id === id ? d.work.planNoteId : null;
  useEffect(() => {
    if (planNoteId)
      api
        .invoke('notes:get', { id: planNoteId })
        .then(setPlan)
        .catch(() => setPlan(null));
    else setPlan(null);
  }, [planNoteId]);
  if (!d || d.work.id !== id) return null;
  const { work: w, proposal } = d;
  const running = issueWorkRunning(w);
  const act = (p: Promise<unknown>) => p.then(load).catch(showError);
  const implement = () => {
    if (
      !confirm(
        `Implement “${w.plan!.title}” in ${w.repo}?\n\nA coding agent makes the change in a fresh checkout of the default branch, the repo's lint and tests run, and it is committed as you. The draft PR then waits here for your approval. Nothing is pushed before that.`,
      )
    )
      return;
    void act(api.invoke('issues:implement', { id }));
  };
  // The commit this work holds now: one that waits for its pull request, or the one that was pushed.
  const held = !!w.commit && (w.status === 'committed' || w.status === 'opened');
  const canImplement = !!w.plan?.doable && ['planned', 'failed', 'stopped', 'no_change'].includes(w.status);
  return (
    <div className="card stack" style={{ marginTop: 16, scrollMarginTop: 12 }} data-testid="issue-drawer" ref={box}>
      <div className="row">
        <strong>
          {issueRef(w)} {w.issue.title}
        </strong>
        <StatusChip status={w.status} />
        <span className="spacer" />
        <button className="link" onClick={onClose}>
          Close
        </button>
      </div>
      <div className="small muted">
        <a href={w.issue.url} target="_blank" rel="noreferrer">
          Open the issue ↗
        </a>
        {w.issue.author && <> · opened by {w.issue.author}</>}
        {w.modelId && <> · {w.modelId}</>}
        {w.costUsd > 0 && <> · {formatUsd(w.costUsd)}</>}
        {w.processId && (
          <>
            {' · '}
            <button className="link small" onClick={() => navigate({ view: 'processes', focusId: w.processId! })}>
              process log
            </button>
          </>
        )}
      </div>
      {w.status === 'planning' && <span className="muted small">Planning (read-only)…</span>}
      {w.status === 'implementing' && <span className="muted small">A coding agent is making the change; the tests run when it finishes.</span>}
      {w.errorText && (
        <span className="error-text small" data-testid="issue-error">
          {w.errorText}
        </span>
      )}

      {w.plan && (
        <section className="stack small" data-testid="issue-plan">
          <strong>{w.plan.doable ? 'Plan' : 'No plan'}</strong>
          {w.plan.doable ? (
            <>
              <span>
                <strong>{w.plan.title}</strong>
                {w.plan.summary && <> · {w.plan.summary}</>}
              </span>
              {w.plan.files.length > 0 && (
                <span className="muted">
                  Files:{' '}
                  {w.plan.files.map((f) => (
                    <code key={f} style={{ marginRight: 6 }}>
                      {f}
                    </code>
                  ))}
                </span>
              )}
              {w.plan.tests && <span className="muted">How to check: {w.plan.tests}</span>}
            </>
          ) : (
            <>
              <span>{w.plan.summary}</span>
              {w.plan.question && <span className="muted">A question for the reporter: {w.plan.question}</span>}
            </>
          )}
          {plan && (
            <details>
              <summary>The plan in full</summary>
              <div className="md card">
                <Markdown text={plan.body} />
              </div>
            </details>
          )}
        </section>
      )}

      {proposal && (
        <section className="stack small" data-testid="issue-proposal">
          <strong>Waiting for you</strong>
          <span>{proposal.title}</span>
          <div className="md card">
            <Markdown text={proposal.previewMd} />
          </div>
          <div className="row">
            <button className="primary" onClick={() => void act(approveProposal(proposal.id, levelOf(taskTypes, proposal.taskKind)))}>
              Approve
            </button>
            <button onClick={() => void act(api.invoke('proposals:reject', { id: proposal.id }))}>Reject</button>
            <span className="muted">Approve pushes the branch and opens the draft PR. Reject discards the commit.</span>
          </div>
        </section>
      )}

      <div className="row wrap">
        {w.prUrl && (
          <a className="button" href={w.prUrl} target="_blank" rel="noreferrer" data-testid="issue-pr">
            Open the PR ↗
          </a>
        )}
        {canImplement && canOpen && (
          <button className="primary" onClick={implement}>
            {w.status === 'planned' ? 'Implement' : 'Implement again'}
          </button>
        )}
        {w.status === 'committed' && !proposal && <button onClick={() => void act(api.invoke('issues:proposeAgain', { id }))}>Propose the PR again</button>}
        {!running && w.status !== 'committed' && w.status !== 'opened' && (
          <button onClick={() => onStartAgain(w)} title="Reads the issue again and makes a new plan">
            Plan again
          </button>
        )}
        {running && <button onClick={() => void act(api.invoke('issues:stop', { id }))}>Stop</button>}
        {w.status === 'committed' && (
          <button
            onClick={() => {
              if (confirm('Discard the commit? Nothing was pushed; the plan stays and can be implemented again.')) void act(api.invoke('issues:stop', { id }));
            }}
          >
            Discard the commit
          </button>
        )}
        {w.reportNoteId && (
          <button className="link" onClick={() => navigate({ view: 'note', id: w.reportNoteId! })}>
            {held ? 'Report and diff' : 'Report'}
          </button>
        )}
      </div>
      {held && (
        <span className="muted small">
          Commit <code>{w.commit!.slice(0, 12)}</code> on <code>{w.branch}</code> into <code>{w.base}</code>
          {w.status === 'committed' ? ' (not pushed)' : ''}
        </span>
      )}
    </div>
  );
}
