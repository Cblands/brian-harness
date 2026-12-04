import { useEffect } from 'react';
import type { InboxItem, NavTarget } from '@shared/types';
import { api, formatTime } from '../api';
import { useIpcQuery } from '../hooks/useIpcQuery';
import { useData } from '../stores/data';

/** Shared by the Inbox view and the tray popover. */
export function InboxList({ compact = false, limit, onOpen }: { compact?: boolean; limit?: number; onOpen(target: NavTarget): void }) {
  const { showError, notify } = useData();
  const { data: items, reload: load } = useIpcQuery('inbox:list', { on: 'inbox:changed', onError: showError });

  useEffect(() => {
    window.addEventListener('focus', load);
    return () => window.removeEventListener('focus', load);
  }, [load]);

  if (!items) return null;
  const act = (p: Promise<unknown>) => p.then(load).catch(showError);
  const row = (it: InboxItem) => <Row key={it.id} it={it} compact={compact} onOpen={onOpen} act={act} />;
  if (compact) {
    return (
      <div>
        {items.length === 0 ? (
          <div className="empty">
            <div style={{ fontSize: 13 }}>Nothing needs you.</div>
          </div>
        ) : (
          items.slice(0, limit).map(row)
        )}
      </div>
    );
  }
  // Mark all as read: the rows shown.
  const markAll = () =>
    act(
      api.invoke('inbox:resolveMany', { ids: items.map((it) => it.id) }).then((n) => {
        if (n) notify(`Marked ${n} as read`);
      }),
    );
  return (
    <div>
      <div className="row" style={{ padding: '8px 12px' }}>
        <span className="spacer" />
        <button disabled={!items.length} onClick={markAll} title="Acknowledge every row shown here">
          Mark all as read
        </button>
      </div>
      {items.length === 0 ? (
        <div className="empty">
          <div style={{ fontSize: 15 }}>Nothing needs you.</div>
          <div className="small">Review requests, changes requested, comments and CI failures on your PRs, and results from reviews land here.</div>
        </div>
      ) : (
        items.slice(0, limit).map(row)
      )}
    </div>
  );
}

function Row({ it, compact, onOpen, act }: { it: InboxItem; compact: boolean; onOpen(target: NavTarget): void; act(p: Promise<unknown>): void }) {
  const prId = it.target?.view === 'prs' ? it.target.prId : undefined;
  return (
    <div className={`inbox-item${it.priority === 'low' ? ' low' : ''}`} data-kind={it.sourceKind}>
      <div className="body">
        <div className="title">{it.title}</div>
        {it.body && <div className="muted">{it.body}</div>}
        <div className="muted small">
          {it.sourceKind.replace(/_/g, ' ')} · {formatTime(it.createdAt)}
        </div>
      </div>
      <div className="actions">
        {it.target && it.actions.includes('open') && (
          <button
            onClick={() => {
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
            onClick={() => act(prId ? api.invoke('prs:seen', { prId }) : api.invoke('inbox:resolve', { id: it.id }))}
          >
            GitHub ↗
          </a>
        )}
        <button title={it.resolveLabel} onClick={() => act(api.invoke('inbox:resolve', { id: it.id }))}>
          {compact ? '✓' : it.resolveLabel}
        </button>
      </div>
    </div>
  );
}
