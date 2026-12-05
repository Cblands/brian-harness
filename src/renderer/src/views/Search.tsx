import { useEffect, useState } from 'react';
import type { SearchHit } from '@shared/types';
import { api, formatTime } from '../api';
import { useData } from '../stores/data';

export function SearchView({ initial }: { initial?: string }) {
  const { navigate, showError } = useData('navigate', 'showError');
  const [q, setQ] = useState(initial ?? '');
  const [hits, setHits] = useState<SearchHit[] | null>(null);

  useEffect(() => {
    const term = q.trim();
    if (!term) {
      setHits(null);
      return;
    }
    const t = setTimeout(() => {
      api.invoke('search:query', { q: term }).then(setHits).catch(showError);
    }, 150);
    return () => clearTimeout(t);
  }, [q, showError]);

  return (
    <div className="page">
      <h1>Search</h1>
      <input
        autoFocus
        placeholder="Search conversations and messages…"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        style={{ width: '100%', padding: '8px 10px', fontSize: 14 }}
      />
      <div className="stack" style={{ marginTop: 12 }}>
        {hits?.map((h, i) => (
          <div
            key={`${h.kind}-${h.messageId ?? h.conversationId}-${i}`}
            className="card"
            style={{ cursor: 'pointer' }}
            onClick={() =>
              h.kind === 'note'
                ? h.reviewId
                  ? navigate({ view: 'prReview', reviewId: h.reviewId })
                  : h.noteId && navigate({ view: 'note', id: h.noteId })
                : navigate({ view: 'chat', conversationId: h.conversationId, messageId: h.messageId ?? undefined })
            }
          >
            <div className="row">
              <strong>{h.conversationTitle}</strong>
              <span className="chip">{h.kind === 'conversation' ? 'title' : h.kind === 'note' ? `${h.role} note` : h.role}</span>
              <span className="spacer" />
              <span className="muted small">{formatTime(h.createdAt)}</span>
            </div>
            {h.kind !== 'conversation' && <Snippet text={h.snippet} />}
          </div>
        ))}
        {hits && hits.length === 0 && <div className="empty">No matches.</div>}
      </div>
    </div>
  );
}

/** FTS snippet() wraps matches in \u0002…\u0003; render those as bold without HTML injection. */
function Snippet({ text }: { text: string }) {
  // eslint-disable-next-line no-control-regex -- the control characters are the FTS snippet markers
  const parts = text.split(/(\u0002[^\u0003]*\u0003)/g);
  return (
    <div className="small" style={{ marginTop: 4 }}>
      {parts.map((p, i) => (p.startsWith('\u0002') ? <strong key={i}>{p.slice(1, -1)}</strong> : <span key={i}>{p}</span>))}
    </div>
  );
}
