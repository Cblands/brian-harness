import { errorHint } from '@shared/errorHints';
import { formatRelative } from '../../api';

/**
 * A failed refresh: one readable line (what failed, then why), a fix when we know one, and
 * the full text on demand. The PR list below keeps the last good data.
 */
export function PollError({ text, at, polling }: { text: string; at: number | null; polling: boolean }) {
  const hint = errorHint(text);
  const firstLine = text.split('\n')[0]!;
  const summary = firstLine.length > 160 ? `${firstLine.slice(0, 157)}…` : firstLine;
  const more = text !== summary;
  return (
    <div className="poll-error" role="alert">
      <div className="row wrap" style={{ gap: 6 }}>
        <strong>Last refresh failed{at ? ` ${formatRelative(at)}` : ''}</strong>
        <span className="muted">· showing the last good data{polling ? ' · retrying now' : ''}</span>
      </div>
      <div className="poll-error-summary">{summary}</div>
      {hint && <div className="small muted">{hint}</div>}
      {more && (
        <details className="small">
          <summary className="muted">Details</summary>
          <pre className="poll-error-detail">{text}</pre>
        </details>
      )}
    </div>
  );
}
