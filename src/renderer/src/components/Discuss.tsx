import { useEffect, useState } from 'react';
import type { DiscussionInfo, DiscussionKind } from '@shared/discussions';
import { api, formatRelative } from '../api';
import { useData } from '../stores/data';

/** "Discuss" on any agent output: opens (or continues) a chat with the agent behind it. */
export function DiscussButton({ kind, refId, label, disabled }: { kind: DiscussionKind; refId: string; label?: string; disabled?: string | null }) {
  const { navigate, showError } = useData('navigate', 'showError');
  const [existing, setExisting] = useState<DiscussionInfo | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const load = () =>
      void api
        .invoke('discussions:find', { kind, refId })
        .then(setExisting)
        .catch(() => setExisting(null));
    load();
    return api.on('discussions:changed', load);
  }, [kind, refId]);

  const open = async () => {
    setBusy(true);
    try {
      const d = await api.invoke('discussions:open', { kind, refId });
      await useData.getState().loadConversations();
      navigate({ view: 'chat', conversationId: d.conversationId });
    } catch (e) {
      showError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <button
      onClick={() => void open()}
      disabled={busy || !!disabled}
      title={disabled ?? 'Chat with the agent behind this: ask questions, push back, then Update Findings to get a new version'}
    >
      {busy ? 'Opening…' : existing ? 'Continue discussion' : (label ?? 'Discuss')}
    </button>
  );
}

/** Above a discussion's thread: what it is about, Update Findings, and the versions it produced. */
export function DiscussionBar({ conversationId, turnRunning }: { conversationId: string; turnRunning: boolean }) {
  const { navigate, showError } = useData('navigate', 'showError');
  const [d, setD] = useState<DiscussionInfo | null>(null);

  useEffect(() => {
    const load = () =>
      void api
        .invoke('discussions:forConversation', { conversationId })
        .then(setD)
        .catch(() => setD(null));
    load();
    return api.on('discussions:changed', load);
  }, [conversationId]);

  if (!d) return null;

  const update = async () => {
    try {
      const r = await api.invoke('discussions:update', { id: d.id });
      setD(r.discussion);
    } catch (e) {
      showError(e);
    }
  };

  const why = d.blocked ?? (!d.canUpdate ? 'This report can be discussed, not updated' : turnRunning ? 'Wait for the reply to finish' : null);

  return (
    <div className="discussion-bar">
      <div className="row">
        <span className="small muted">Discussing</span>
        {d.target ? (
          <button className="link" onClick={() => navigate(d.target!)} title="Open the original">
            {d.title}
          </button>
        ) : (
          <span>{d.title}</span>
        )}
        <span style={{ flex: 1 }} />
        {d.canUpdate ? (
          <button
            className="primary"
            onClick={() => void update()}
            disabled={d.updating || !!why}
            title={why ?? 'Have the agent rewrite its output with what this discussion established; it becomes a new version, the original stays'}
          >
            {d.updating ? 'Updating findings…' : 'Update findings'}
          </button>
        ) : null}
      </div>
      {d.blocked ? <div className="small warn">{d.blocked}</div> : null}
      {d.versions.length ? (
        <div className="small muted">
          Versions:{' '}
          {d.versions.map((v, i) => (
            <span key={v.refId}>
              {i ? ' · ' : ''}
              <button className="link" onClick={() => navigate(v.target)} title={v.title}>
                v{i + 2}
              </button>{' '}
              ({formatRelative(v.at)})
            </span>
          ))}
        </div>
      ) : null}
    </div>
  );
}
