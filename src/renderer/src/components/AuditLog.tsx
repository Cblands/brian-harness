import { useCallback, useEffect, useRef, useState } from 'react';
import { AUDIT_PAGE, type AuditEntry } from '@shared/audit';
import { api, formatTime } from '../api';
import { useData } from '../stores/data';

/** Rows the list already holds stay; rows it does not hold yet are newer, and go on top. */
function withNewer(newest: AuditEntry[], held: AuditEntry[]): AuditEntry[] {
  const have = new Set(held.map((r) => r.id));
  return [...newest.filter((r) => !have.has(r.id)), ...held];
}

/**
 * The audit log: every write Brian made to an outside system and every repository command it ran
 * on this Mac, newest first, a page at a time, with a search over the whole log. Read-only; the
 * rows are written by the main process when the thing happens.
 */
export function AuditLog() {
  const { showError } = useData('showError');
  const [typed, setTyped] = useState('');
  const [query, setQuery] = useState('');
  const [rows, setRows] = useState<AuditEntry[]>([]);
  /** Whether the last page asked for came back full, so there may be older rows. */
  const [more, setMore] = useState(false);
  // The search the rows on screen belong to: an answer to an earlier search is dropped.
  const current = useRef(query);
  current.current = query;
  // Whether older pages are on screen: a refresh then adds what is new instead of starting over.
  const paged = useRef(false);

  useEffect(() => {
    const t = setTimeout(() => setQuery(typed.trim()), 250);
    return () => clearTimeout(t);
  }, [typed]);

  const load = useCallback(
    (from: 'start' | 'refresh') => {
      api
        .invoke('audit:recent', query ? { query } : undefined)
        .then((newest) => {
          if (current.current !== query) return;
          if (from === 'refresh' && paged.current) return setRows((held) => withNewer(newest, held));
          paged.current = false;
          setRows(newest);
          setMore(newest.length === AUDIT_PAGE);
        })
        .catch(showError);
    },
    [query, showError],
  );

  useEffect(() => {
    load('start');
    // A write goes through a proposal or a job, and both tell the windows when they move.
    const offs = (['inbox:changed', 'jobs:changed'] as const).map((push) => api.on(push, () => load('refresh')));
    return () => offs.forEach((off) => off());
  }, [load]);

  const older = () => {
    const last = rows.at(-1);
    if (!last) return;
    api
      .invoke('audit:recent', { query: query || undefined, before: { at: last.at, id: last.id } })
      .then((page) => {
        if (current.current !== query) return;
        paged.current = true;
        setRows((held) => [...held, ...page.filter((r) => !held.some((h) => h.id === r.id))]);
        setMore(page.length === AUDIT_PAGE);
      })
      .catch(showError);
  };

  const count = `${rows.length}${more ? '+' : ''}`;
  return (
    <details className="card" data-testid="audit-log">
      <summary style={{ cursor: 'pointer' }}>
        <strong>Audit log</strong>{' '}
        <span className="muted small">
          {query
            ? `${count} matching "${query}"`
            : rows.length
              ? `the last ${rows.length} writes and local commands`
              : 'nothing yet: no write to an outside system, and no repository command'}
        </span>
      </summary>
      <div className="row" style={{ margin: '8px 0' }}>
        <span className="muted small">
          Each write to GitHub, your alert provider, an MCP server or the brain, and each setup, test or lint command of a repository, with who asked for it and
          how it ended.
        </span>
        <span className="spacer" />
        <input
          type="search"
          aria-label="Search the audit log"
          placeholder="Search: a kind, a repository, failed…"
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          style={{ width: 260 }}
        />
        <button className="small" onClick={() => load('start')}>
          Refresh
        </button>
      </div>
      {query && rows.length === 0 && <span className="muted small">No row holds every word of the search.</span>}
      {rows.length > 0 && (
        <table>
          <thead>
            <tr>
              <th style={{ width: 150 }}>When</th>
              <th style={{ width: 70 }}>Who</th>
              <th style={{ width: 190 }}>Kind</th>
              <th>What</th>
              <th style={{ width: 200 }}>Result</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} data-kind={r.taskKind}>
                <td className="small">{formatTime(r.at)}</td>
                <td className="small">{r.actor === 'user' ? 'you' : 'Brian'}</td>
                <td className="small">
                  <code>{r.taskKind}</code>
                </td>
                <td className="small" style={{ wordBreak: 'break-word' }}>
                  {r.what}
                </td>
                <td className="small">
                  <span className={`chip ${r.result === 'ok' ? 'ok' : 'warn'}`}>{r.result === 'ok' ? 'done' : 'failed'}</span>
                  {r.detail ? <span className="muted"> {r.detail.length > 160 ? `${r.detail.slice(0, 160)}…` : r.detail}</span> : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {more && (
        <div className="row" style={{ marginTop: 8 }}>
          <button className="small" onClick={older}>
            Older rows
          </button>
          <span className="muted small">{rows.length} shown</span>
        </div>
      )}
    </details>
  );
}
