import type { AccountView, RateLimitWindow } from '@shared/types';
import { formatRelative } from '../api';

const ORDER = ['five_hour', 'seven_day'];

/** Plan limit windows as bars (% used, reset time) for one account. */
export function LimitBars({ account, compact = false }: { account: AccountView; compact?: boolean }) {
  const now = Date.now();
  const windows = account.windows.filter((w) => w.remaining !== null).sort((a, b) => rank(a) - rank(b) || a.kind.localeCompare(b.kind));

  return (
    <div className={`limits${compact ? ' compact' : ''}`}>
      {windows.map((w) => {
        const reset = w.resetsAt !== null && w.resetsAt <= now;
        const used = reset ? 0 : 1 - w.remaining!;
        const cls = used >= 0.95 ? 'danger' : used >= 0.8 ? 'warn' : '';
        return (
          <div key={w.kind} className="limit-row" data-kind={w.kind}>
            <span className="limit-label">{w.kind.replace(/_/g, ' ')}</span>
            <div className={`bar ${cls}`}>
              <div style={{ width: `${Math.round(used * 100)}%` }} />
            </div>
            <span className="limit-pct">{Math.round(used * 100)}%</span>
            <span className="muted small">{reset ? 'reset' : w.resetsAt ? `resets ${formatRelative(w.resetsAt)}` : ''}</span>
          </div>
        );
      })}
    </div>
  );
}

function rank(w: RateLimitWindow): number {
  const i = ORDER.indexOf(w.kind);
  return i < 0 ? ORDER.length : i;
}
