import { useCallback, useEffect, useState } from 'react';
import type { BrainSuggestion, ContextLogEntry, DigestInfo } from '@shared/brain';
import { BRAIN_EDIT_KINDS, type BrainHit, type BrainTab } from '@shared/types';
import { api, formatRelative, formatTime } from '../api';
import { useIpcQuery } from '../hooks/useIpcQuery';
import { HowTo } from '../components/HowTo';
import { Markdown } from '../components/Markdown';
import { useData } from '../stores/data';
import { ProfilePanel } from './Profile';

const TABS: { id: BrainTab; label: string }[] = [
  { id: 'search', label: 'Search' },
  { id: 'notes', label: 'Notes' },
  { id: 'suggestions', label: 'Suggestions' },
  { id: 'digests', label: 'Digests' },
  { id: 'profile', label: 'Profile' },
  { id: 'context', label: 'Context used' },
];

/** The brain: hybrid search, notes by kind with an editor, suggestions, the profile and the context log. */
export function BrainView({ tab = 'search', noteId, q }: { tab?: BrainTab; noteId?: string; q?: string }) {
  const { navigate } = useData('navigate');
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
      {tab === 'digests' && <DigestsTab />}
      {tab === 'profile' && <ProfilePanel />}
      {tab === 'context' && <ContextTab />}
    </div>
  );
}

function SearchTab({ initial }: { initial?: string }) {
  const { navigate, showError } = useData('navigate', 'showError');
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
          The brain is what Brian knows: your notes, people and services, decisions, and everything it wrote (PR reviews, investigations, fix reports, digests).
          Search matches words and, when embeddings are on (Settings › Brain), meaning too.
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
  const { navigate, showError, notify } = useData('navigate', 'showError', 'notify');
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

function ProfileSuggestions() {
  const { showError, notify } = useData('showError', 'notify');
  const { data: list, setData: setList } = useIpcQuery('brain:profileSuggestions', { on: 'brain:changed', onError: showError });
  const [edits, setEdits] = useState<Record<string, string>>({});
  return (
    <section className="stack" data-testid="profile-suggestions">
      <div className="row">
        <h2 style={{ margin: 0 }}>For your profile</h2>
        <span className="spacer" />
        <button
          className="link"
          onClick={() =>
            void api
              .invoke('brain:consolidateNow')
              .then(() => notify('Consolidation started (Processes)'))
              .catch(showError)
          }
        >
          Run consolidation now
        </button>
      </div>
      <p className="muted small">
        Facts the nightly consolidation saw in at least three of Brian&apos;s episodic notes. Applying one adds it as a line to that profile section (edit it
        first if you like); nothing changes your profile by itself.
      </p>
      {list?.map((s) => (
        <div key={s.id} className="card stack" data-testid="profile-suggestion" style={{ gap: 6 }}>
          <div className="row small">
            <span className="chip">{s.section}</span>
            <span className="muted">
              from {s.evidence.length} notes · {formatRelative(s.createdAt)}
            </span>
          </div>
          <input aria-label="Suggested line" value={edits[s.id] ?? s.text} onChange={(e) => setEdits({ ...edits, [s.id]: e.target.value })} />
          <div className="row">
            <span className="spacer" />
            <button className="link" onClick={() => void api.invoke('brain:dismissProfileSuggestion', { id: s.id }).then(setList).catch(showError)}>
              Dismiss
            </button>
            <button
              className="primary"
              onClick={() =>
                void api
                  .invoke('brain:applyProfileSuggestion', { id: s.id, text: edits[s.id] ?? s.text })
                  .then((l) => {
                    setList(l);
                    notify(`Added to your profile under ${s.section}`);
                  })
                  .catch(showError)
              }
            >
              Add to profile
            </button>
          </div>
        </div>
      ))}
      {list && !list.length && <div className="empty small">No profile suggestions waiting.</div>}
    </section>
  );
}

function SuggestionsTab() {
  const { showError, notify } = useData('showError', 'notify');
  const [list, setList] = useState<BrainSuggestion[] | null>(null);
  const load = useCallback(() => void api.invoke('brain:suggestions').then(setList).catch(showError), [showError]);
  useEffect(load, [load]);
  return (
    <div className="stack">
      <ProfileSuggestions />
      <h2 style={{ margin: '12px 0 0' }}>New notes</h2>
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

const DIGEST_KIND: Record<DigestInfo['kind'], string> = { repo: 'Repository', alert: 'Alert runbook', agent: 'Agent' };

function DigestsTab() {
  const { showError, navigate } = useData('showError', 'navigate');
  const { data: list, reload: load } = useIpcQuery('brain:digests', { on: 'brain:changed', onError: showError });
  return (
    <div className="stack">
      <p className="muted small">
        Short summaries (≤ 300 tokens) the cheap model (Settings › General) keeps for each repository, alert runbook and agent with recent activity: refreshed
        when the sources change, at most hourly. The morning and end-of-day briefs read them; search and auto-context find them like notes. Turn kinds off in
        Settings › Brain.
      </p>
      {list?.map((d) => (
        <div key={d.scope} className="card stack" data-testid="digest" style={{ gap: 6 }}>
          <div className="row small">
            <span className="chip">{DIGEST_KIND[d.kind]}</span>
            <strong>{d.label}</strong>
            {d.stale && <span className="chip warn">sources changed</span>}
            <span className="spacer" />
            <span className="muted">{d.updatedAt ? `updated ${formatRelative(d.updatedAt)} · ${d.tokens} tokens` : 'no digest yet'}</span>
            {d.noteId && (
              <button className="link" onClick={() => navigate({ view: 'note', id: d.noteId! })}>
                Note
              </button>
            )}
            <button disabled={d.running} onClick={() => void api.invoke('brain:refreshDigest', { scope: d.scope }).then(load).catch(showError)}>
              {d.running ? 'Refreshing…' : 'Refresh now'}
            </button>
          </div>
          {d.content && (
            <div className="md small">
              <Markdown text={d.content} />
            </div>
          )}
        </div>
      ))}
      {list && !list.length && <div className="empty">No activity to digest yet.</div>}
    </div>
  );
}

function ContextTab() {
  const { navigate, showError } = useData('navigate', 'showError');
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
