import { useCallback, useEffect, useState } from 'react';
import type { BrainSuggestion, ContextLogEntry } from '@shared/brain';
import { BRAIN_EDIT_KINDS, type BrainHit, type BrainTab } from '@shared/types';
import { api, formatRelative, formatTime } from '../api';
import { useIpcQuery } from '../hooks/useIpcQuery';
import { HowTo } from '../components/HowTo';
import { useData } from '../stores/data';
import { ProfilePanel } from './Profile';

const TABS: { id: BrainTab; label: string }[] = [
  { id: 'search', label: 'Search' },
  { id: 'notes', label: 'Notes' },
  { id: 'suggestions', label: 'Suggestions' },
  { id: 'profile', label: 'Profile' },
  { id: 'context', label: 'Context used' },
];

/** The brain: hybrid search, notes by kind with an editor, suggestions, the profile and the context log. */
export function BrainView({ tab = 'search', noteId, q }: { tab?: BrainTab; noteId?: string; q?: string }) {
  const { navigate } = useData();
  const { data: status } = useIpcQuery('brain:status', { on: 'brain:changed' });
  return (
    <div className="page" data-testid="brain-view">
      <div className="row" style={{ marginBottom: 12 }}>
        <h1 style={{ margin: 0 }}>Brain</h1>
        {status && (
          <span className="muted small" data-testid="brain-status">
            {status.notes.toLocaleString()} notes ·{' '}
            {status.vector.available
              ? status.embedded
                ? `${status.embedded.toLocaleString()} embedded`
                : 'full-text search'
              : 'full-text search (vector extension unavailable)'}
          </span>
        )}
        <span className="spacer" />
        <div className="tabs" role="tablist">
          {TABS.map((t) => (
            <button
              key={t.id}
              role="tab"
              aria-selected={t.id === tab}
              className={t.id === tab ? 'active' : ''}
              onClick={() => navigate({ view: 'brain', tab: t.id })}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>
      {tab === 'search' && <SearchTab initial={q} />}
      {tab === 'notes' && <NotesTab counts={status?.countsByKind ?? {}} focusId={noteId} />}
      {tab === 'suggestions' && <SuggestionsTab />}
      {tab === 'profile' && <ProfilePanel />}
      {tab === 'context' && <ContextTab />}
    </div>
  );
}

function SearchTab({ initial }: { initial?: string }) {
  const { navigate, showError } = useData();
  const [q, setQ] = useState(initial ?? '');
  const [res, setRes] = useState<{ hits: BrainHit[]; vectors: boolean } | null>(null);
  useEffect(() => {
    const term = q.trim();
    if (!term) {
      setRes(null);
      return;
    }
    const t = setTimeout(() => void api.invoke('brain:search', { query: term, limit: 30 }).then(setRes).catch(showError), 250);
    return () => clearTimeout(t);
  }, [q, showError]);
  return (
    <div className="stack">
      <HowTo id="brain">
        <p>
          The brain is what Brian knows: your notes, people and services, decisions, and everything it wrote (PR reviews, investigations, fix reports). Search
          matches words and, when embeddings are on (Settings › Brain), meaning too.
        </p>
        <p>
          With <strong>Brain on</strong> in the chat composer (and <em>Auto-context</em> on agents), the most relevant notes are added to each message; the turn
          lists them under &quot;Context used&quot;. Everything stays on this Mac, except that with embeddings on, note text (secrets redacted) and your
          messages are sent to the embedding account to compute vectors.
        </p>
      </HowTo>
      <input
        autoFocus
        aria-label="Search the brain"
        placeholder="Search the brain…"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        style={{ width: '100%', padding: '8px 10px', fontSize: 14 }}
      />
      {res && (
        <div className="muted small" data-testid="brain-search-mode">
          {res.vectors ? 'Words and meaning' : 'Words only'} · {res.hits.length} result{res.hits.length === 1 ? '' : 's'}
        </div>
      )}
      {res?.hits.map((h) => (
        <div key={h.id} className="card" style={{ cursor: 'pointer' }} data-testid="brain-hit" onClick={() => navigate({ view: 'note', id: h.id })}>
          <div className="row">
            <strong>{h.title}</strong>
            <span className="chip">{h.kind}</span>
            <span className="spacer" />
            <span className="muted small" title={`score ${h.score.toFixed(4)}${h.similarity !== null ? ` · similarity ${h.similarity.toFixed(2)}` : ''}`}>
              {formatRelative(h.updatedAt)}
            </span>
          </div>
          <div className="small muted" style={{ marginTop: 4 }}>
            {h.snippet}
          </div>
        </div>
      ))}
      {res && !res.hits.length && <div className="empty">No notes match.</div>}
    </div>
  );
}

function NotesTab({ counts, focusId }: { counts: Record<string, number>; focusId?: string }) {
  const { navigate, showError, notify } = useData();
  const [kind, setKind] = useState<string | null>(null);
  const { data: notes, reload: load } = useIpcQuery('brain:notes', { args: { kind, limit: 200 }, on: 'brain:changed', onError: showError, initial: [] });
  const [editing, setEditing] = useState<{ id: string | null; kind: string; title: string; body: string } | null>(null);
  useEffect(() => {
    if (focusId)
      void api
        .invoke('notes:get', { id: focusId })
        .then((n) => setEditing({ id: n.id, kind: n.kind, title: n.title, body: n.body }))
        .catch(showError);
  }, [focusId, showError]);
  const kinds = Object.entries(counts).sort((a, b) => b[1] - a[1]);
  const save = () =>
    editing &&
    void api
      .invoke('brain:noteSave', { id: editing.id, kind: editing.kind, title: editing.title.trim(), body: editing.body })
      .then(() => {
        notify('Note saved');
        setEditing(null);
        load();
      })
      .catch(showError);
  const remove = (n: { id: string; title: string }) => {
    if (!confirm(`Delete "${n.title}"? This can't be undone.`)) return;
    void api
      .invoke('brain:noteDelete', { id: n.id })
      .then(() => {
        setEditing(null);
        load();
      })
      .catch(showError);
  };
  return (
    <div className="stack">
      <div className="row wrap">
        <button className={`chip${kind === null ? ' accent' : ''}`} onClick={() => setKind(null)}>
          All · {Object.values(counts).reduce((a, b) => a + b, 0)}
        </button>
        {kinds.map(([k, n]) => (
          <button key={k} className={`chip${kind === k ? ' accent' : ''}`} onClick={() => setKind(k)}>
            {k} · {n}
          </button>
        ))}
        <span className="spacer" />
        <button
          className="primary"
          onClick={() => setEditing({ id: null, kind: kind && (BRAIN_EDIT_KINDS as readonly string[]).includes(kind) ? kind : 'note', title: '', body: '' })}
        >
          New note
        </button>
      </div>
      {editing && (
        <div className="card stack" data-testid="note-editor">
          <div className="row">
            <select
              aria-label="Kind"
              value={editing.kind}
              disabled={!!editing.id && !(BRAIN_EDIT_KINDS as readonly string[]).includes(editing.kind)}
              onChange={(e) => setEditing({ ...editing, kind: e.target.value })}
            >
              {[...new Set([...BRAIN_EDIT_KINDS, editing.kind])].map((k) => (
                <option key={k} value={k}>
                  {k}
                </option>
              ))}
            </select>
            <input
              aria-label="Title"
              placeholder="Title"
              value={editing.title}
              onChange={(e) => setEditing({ ...editing, title: e.target.value })}
              style={{ flex: 1 }}
            />
          </div>
          <textarea
            aria-label="Body"
            rows={14}
            value={editing.body}
            onChange={(e) => setEditing({ ...editing, body: e.target.value })}
            style={{ fontFamily: 'var(--mono)' }}
            placeholder="Markdown"
          />
          <div className="row">
            {editing.id && (
              <button className="link danger" onClick={() => remove({ id: editing.id!, title: editing.title })}>
                Delete
              </button>
            )}
            <span className="spacer" />
            <button onClick={() => setEditing(null)}>Cancel</button>
            <button className="primary" disabled={!editing.title.trim()} onClick={save}>
              Save
            </button>
          </div>
        </div>
      )}
      <table>
        <thead>
          <tr>
            <th>Title</th>
            <th>Kind</th>
            <th>Updated</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {notes.map((n) => (
            <tr key={n.id} data-testid="note-row">
              <td>
                <button className="link" onClick={() => navigate({ view: 'note', id: n.id })}>
                  {n.title}
                </button>
              </td>
              <td>
                <span className="chip">{n.kind}</span>
              </td>
              <td className="muted small">{formatTime(n.updatedAt)}</td>
              <td>
                <button
                  className="link"
                  onClick={() =>
                    void api
                      .invoke('notes:get', { id: n.id })
                      .then((x) => setEditing({ id: x.id, kind: x.kind, title: x.title, body: x.body }))
                      .catch(showError)
                  }
                >
                  Edit
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {!notes.length && <div className="empty">No notes{kind ? ` of kind ${kind}` : ''} yet.</div>}
    </div>
  );
}

function SuggestionsTab() {
  const { showError, notify } = useData();
  const [list, setList] = useState<BrainSuggestion[] | null>(null);
  const load = useCallback(() => void api.invoke('brain:suggestions').then(setList).catch(showError), [showError]);
  useEffect(load, [load]);
  return (
    <div className="stack">
      <p className="muted small">
        People and services Brian already knows about (GitHub teammates and stars, Settings › Repos, runbooks, alert sources) that have no note yet. Nothing is
        added unless you click.
      </p>
      {list?.map((s) => (
        <div key={s.key} className="card row" data-testid="brain-suggestion">
          <span className="chip">{s.kind}</span>
          <strong>{s.title}</strong>
          <span className="muted small">from {s.from}</span>
          <span className="spacer" />
          <button className="link" onClick={() => void api.invoke('brain:dismissSuggestion', { key: s.key }).then(load).catch(showError)}>
            Dismiss
          </button>
          <button
            onClick={() =>
              void api
                .invoke('brain:addSuggestion', { key: s.key })
                .then((n) => {
                  notify(`Added ${n.title} as a ${n.kind} note`);
                  load();
                })
                .catch(showError)
            }
          >
            Add as note
          </button>
        </div>
      ))}
      {list && !list.length && <div className="empty">No suggestions right now.</div>}
    </div>
  );
}

function ContextTab() {
  const { navigate, showError } = useData();
  const [log, setLog] = useState<ContextLogEntry[] | null>(null);
  useEffect(() => void api.invoke('brain:contextLog', { limit: 100 }).then(setLog).catch(showError), [showError]);
  return (
    <div className="stack">
      <p className="muted small">Each time auto-context added notes to a prompt: when, for which turn, and which notes.</p>
      {log?.map((e, i) => (
        <div key={`${e.messageId}-${i}`} className="card stack" data-testid="context-log-entry" style={{ gap: 4 }}>
          <div className="row small">
            <span>{formatTime(e.at)}</span>
            <span className="chip">{e.origin}</span>
            <span className="muted">≈ {e.tokens.toLocaleString()} tokens</span>
            <span className="spacer" />
            {e.conversationId && (
              <button className="link" onClick={() => navigate({ view: 'chat', conversationId: e.conversationId!, messageId: e.messageId ?? undefined })}>
                Open turn
              </button>
            )}
          </div>
          <div className="row wrap small">
            {e.sources.map((s) => (
              <button key={s.id} className="chip" onClick={() => navigate({ view: 'note', id: s.id })}>
                {s.title} · {s.kind}
              </button>
            ))}
          </div>
        </div>
      ))}
      {log && !log.length && <div className="empty">Auto-context hasn&apos;t added anything yet.</div>}
    </div>
  );
}
