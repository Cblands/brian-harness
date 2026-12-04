import { useEffect, useState } from 'react';
import type { InboxItem, NavTarget } from '@shared/types';
import { api, formatTime } from '../api';
import { useIpcQuery } from '../hooks/useIpcQuery';
import { useData } from '../stores/data';
import { approveProposal } from '../views/Autonomy';
import { Markdown } from './Markdown';
import { RunControls } from './PipelineDrawer';

/** Shared by the Inbox view and the tray popover. */
type SourceFilter = 'all' | 'prs' | 'proposals' | 'agents' | 'other';
const FILTERS: { id: SourceFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'prs', label: 'PRs' },
  { id: 'proposals', label: 'Proposals' },
  { id: 'agents', label: 'Agents' },
  { id: 'other', label: 'Other' },
];
const sourceOf = (it: InboxItem): SourceFilter =>
  it.id.startsWith('proposal:')
    ? 'proposals'
    : it.id.startsWith('agent_run:')
      ? 'agents'
      : it.sourceKind.startsWith('pr_') || it.id.startsWith('pipeline:')
        ? 'prs'
        : 'other';

export function InboxList({ compact = false, limit, onOpen }: { compact?: boolean; limit?: number; onOpen(target: NavTarget): void }) {
  const { showError, notify } = useData();
  const { data: all, reload: load } = useIpcQuery('inbox:list', { on: 'inbox:changed', onError: showError });
  const [filter, setFilter] = useState<SourceFilter>('all');

  useEffect(() => {
    window.addEventListener('focus', load);
    return () => window.removeEventListener('focus', load);
  }, [load]);

  if (!all) return null;
  const items = compact || filter === 'all' ? all : all.filter((it) => sourceOf(it) === filter);
  const attention = items.filter((it) => it.tier === 'attention');
  const activity = items.filter((it) => it.tier === 'activity');
  const act = (p: Promise<unknown>) => p.then(load).catch(showError);
  const row = (it: InboxItem) => <Row key={it.id} it={it} compact={compact} onOpen={onOpen} act={act} />;
  // The popover shows attention only, with a pointer to the rest.
  if (compact) {
    return (
      <div>
        {attention.length === 0 ? (
          <div className="empty">
            <div style={{ fontSize: 13 }}>Nothing needs you.</div>
          </div>
        ) : (
          attention.slice(0, limit).map(row)
        )}
        {activity.length > 0 && (
          <button className="link small inbox-more" onClick={() => onOpen({ view: 'inbox' })}>
            {activity.length} in Activity
          </button>
        )}
      </div>
    );
  }
  // Mark all as read: the rows shown (current filter), proposals excepted (they need a decision).
  const readable = items.filter((it) => !it.proposal);
  const markAll = () =>
    act(
      api.invoke('inbox:resolveMany', { ids: readable.map((it) => it.id) }).then((n) => {
        if (n) notify(`Marked ${n} as read${items.length > readable.length ? '; proposals still wait for a decision' : ''}`);
      }),
    );
  return (
    <div>
      <div className="row inbox-filter" style={{ padding: '8px 12px' }}>
        <div className="seg" role="radiogroup" aria-label="Inbox source">
          {FILTERS.map((f) => {
            const n = f.id === 'all' ? all.length : all.filter((it) => sourceOf(it) === f.id).length;
            return (
              <button key={f.id} role="radio" aria-checked={filter === f.id} className={filter === f.id ? 'on' : ''} onClick={() => setFilter(f.id)}>
                {f.label}
                {n ? ` ${n}` : ''}
              </button>
            );
          })}
        </div>
        <span className="spacer" />
        <button disabled={!readable.length} onClick={markAll} title="Acknowledge every row shown here (proposals stay: they need Approve or Reject)">
          Mark all as read
        </button>
      </div>
      <div className="inbox-section" data-section="attention">
        {attention.length === 0 ? (
          <div className="empty">
            <div style={{ fontSize: 15 }}>Nothing needs you.</div>
            <div className="small">
              Review requests, changes requested, comments and CI failures on your PRs, and results from reviews land here (alerts live in On-call). FYIs go to
              Activity below; choose per kind in Settings › GitHub.
            </div>
          </div>
        ) : (
          attention.slice(0, limit).map(row)
        )}
      </div>
      {activity.length > 0 && (
        <details className="inbox-activity" data-section="activity">
          <summary>
            Activity <span className="chip">{activity.length}</span>
            <span className="muted small"> FYIs: merged and closed PRs, approvals, bot reviews, team requests</span>
          </summary>
          {activity.map(row)}
        </details>
      )}
    </div>
  );
}

function Row({ it, compact, onOpen, act }: { it: InboxItem; compact: boolean; onOpen(target: NavTarget): void; act(p: Promise<unknown>): void }) {
  const prId = it.prId ?? (it.target?.view === 'prs' ? it.target.prId : undefined);
  const opened = () => void api.invoke('inbox:opened', { id: it.id }).catch(() => {});
  return (
    <div className={`inbox-item${it.priority === 'low' || it.tier === 'activity' ? ' low' : ''}`} data-kind={it.sourceKind}>
      <div className="body">
        <div className="title">{it.title}</div>
        {it.body && <div className="muted">{it.body}</div>}
        <div className="muted small">
          {it.sourceKind.replace(/_/g, ' ')} · {formatTime(it.updatedAt ?? it.createdAt)}
          {it.updatedAt ? ' (updated)' : ''}
          {it.proposal?.expiresAt ? ` · expires ${formatTime(it.proposal.expiresAt)}` : ''}
        </div>
        {it.events && it.events.length > 1 && !compact && (
          <details className="small inbox-events">
            <summary>{it.events.length} events</summary>
            {it.events.map((e) => (
              <div key={e.id} className={e.tier === 'activity' ? 'muted' : ''}>
                {formatTime(e.at)} · {e.title}
                {e.body && e.body !== e.title ? <span className="muted"> · {e.body}</span> : null}
              </div>
            ))}
          </details>
        )}
        {it.proposal && !compact && (
          <details className="small proposal-preview">
            <summary>What it will do</summary>
            <Markdown text={it.proposal.preview} />
          </details>
        )}
      </div>
      <div className="actions">
        {it.proposal && it.actions.includes('approve') && (
          <button
            className="primary"
            title={
              it.proposal.level === 'act_with_approval' || it.proposal.level === 'act_and_report'
                ? 'Run it now'
                : `${it.proposal.taskKind} is set to ${it.proposal.level}; you will be asked to raise it`
            }
            onClick={() => act(approveProposal(it.proposal!.id, it.proposal!.taskKind, it.proposal!.level))}
          >
            Approve
          </button>
        )}
        {it.pipeline && (
          <RunControls
            run={{
              id: it.pipeline.runId,
              status: it.pipeline.status as 'running' | 'waiting_approval' | 'paused',
              waitingOn: it.pipeline.waitingOn as 'stage' | 'gate' | 'proposal' | 'user' | null,
              lastGate: it.pipeline.lastGate,
            }}
            compact
          />
        )}
        {it.actions.includes('review_comments') && prId && (
          <button
            className="primary"
            title="Start a comment review with your last-used account and model"
            onClick={() =>
              act(
                api
                  .invoke('prs:reviewDefaults')
                  .then((d) => api.invoke('prs:commentReview', { prId, ...d }))
                  .then(() => api.invoke('inbox:resolve', { id: it.id })),
              )
            }
          >
            Review comments
          </button>
        )}
        {it.target && it.actions.includes('open') && (
          <button
            onClick={() => {
              opened();
              onOpen(it.target!);
              if (it.openResolves) act(api.invoke('inbox:resolve', { id: it.id }));
            }}
          >
            Open
          </button>
        )}
        {it.externalUrl && (
          <a
            className="button"
            href={it.externalUrl}
            target="_blank"
            rel="noreferrer"
            title="Open on GitHub (acknowledges this PR's items)"
            onClick={() => {
              opened();
              act(prId ? api.invoke('prs:seen', { prId }) : api.invoke('inbox:resolve', { id: it.id }));
            }}
          >
            GitHub ↗
          </a>
        )}
        <button title={it.resolveLabel} onClick={() => act(api.invoke('inbox:resolve', { id: it.id }))}>
          {compact && !it.proposal ? '✓' : it.resolveLabel}
        </button>
      </div>
    </div>
  );
}
