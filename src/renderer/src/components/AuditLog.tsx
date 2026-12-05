import { formatTime } from '../api';
import { useIpcQuery } from '../hooks/useIpcQuery';
import { useData } from '../stores/data';

/**
 * The audit log: every write Brian made to an outside system and every repository command it ran
 * on this Mac, newest first. Read-only; the rows are written by the main process when the thing
 * happens.
 */
export function AuditLog() {
  const { showError } = useData('showError');
  // A write goes through a proposal or a job, and both tell the windows when they move.
  const { data: rows, reload } = useIpcQuery('audit:recent', { on: ['inbox:changed', 'jobs:changed'], onError: showError, initial: [] });
  return (
    <details className="card" data-testid="audit-log">
      <summary style={{ cursor: 'pointer' }}>
        <strong>Audit log</strong>{' '}
        <span className="muted small">
          {rows.length ? `the last ${rows.length} writes and local commands` : 'nothing yet: no write to an outside system, and no repository command'}
        </span>
      </summary>
      <div className="row" style={{ margin: '8px 0' }}>
        <span className="muted small">
          Each write to GitHub, your alert provider, an MCP server or the brain, and each setup, test or lint command of a repository, with who asked for it and
          how it ended.
        </span>
        <span className="spacer" />
        <button className="small" onClick={reload}>
          Refresh
        </button>
      </div>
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
            {rows.map((r, i) => (
              <tr key={`${r.at}-${i}`} data-kind={r.taskKind}>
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
    </details>
  );
}
