import type { AccountView, RateLimitWindow } from '@shared/types';
import { formatRelative, formatUsd } from '../api';

const ORDER = ['five_hour', 'seven_day'];

/** Plan limit windows as bars (% used, reset time) plus sync status for one account. */
export function LimitBars({ account, compact = false }: { account: AccountView; compact?: boolean }) {
  const now = Date.now();
  const windows = account.windows.filter((w) => w.remaining !== null).sort((a, b) => rank(a) - rank(b) || a.kind.localeCompare(b.kind));
  const sync = account.usageSync;

  return (
    <div className={`limits${compact ? ' compact' : ''}`}>
      {windows.map((w) => {
        const reset = w.resetsAt !== null && w.resetsAt <= now;
        const used = reset ? 0 : 1 - w.remaining!;
        const cls = used >= 0.95 ? 'danger' : used >= 0.8 ? 'warn' : '';
        return (
          <div key={w.kind} className="limit-row" data-kind={w.kind}>
            <span className="limit-label">{w.label ?? w.kind.replace(/_/g, ' ')}</span>
            <div className={`bar ${cls}`}>
              <div style={{ width: `${Math.round(used * 100)}%` }} />
            </div>
            <span className="limit-pct">{Math.round(used * 100)}%</span>
            <span className="muted small">{reset ? 'reset' : w.resetsAt ? `resets ${formatRelative(w.resetsAt)}` : ''}</span>
          </div>
        );
      })}
      {account.kind === 'api' && sync?.orgSpendUsd != null && (
        <div className="small">
          Org spend this {account.budgetPeriod}: <strong>{formatUsd(sync.orgSpendUsd)}</strong> <span className="muted">(all keys, from provider)</span>
        </div>
      )}
      <SyncNote account={account} hasWindows={windows.length > 0} />
    </div>
  );
}

function SyncNote({ account, hasWindows }: { account: AccountView; hasWindows: boolean }) {
  const s = account.usageSync;
  if (!s) return account.kind === 'cli' ? <div className="muted small">Not synced yet</div> : null;
  if (s.status === 'error')
    return (
      <div className="small" style={{ color: 'var(--danger)' }}>
        Sync failed: {s.detail}
      </div>
    );
  if (s.status === 'no_data') return <div className="muted small">{s.detail}</div>;
  if (s.status === 'unsupported') return account.kind === 'api' && !hasWindows ? <div className="muted small">{s.detail}</div> : null;
  // Codex data is as old as the account's last turn; say so when it's not fresh.
  const stale = s.asOf !== null && s.syncedAt - s.asOf > 15 * 60_000;
  return <div className="muted small">{stale ? `As of last turn ${formatRelative(s.asOf!)}` : `Synced ${formatRelative(s.syncedAt)}`}</div>;
}

function rank(w: RateLimitWindow): number {
  const i = ORDER.indexOf(w.kind);
  return i < 0 ? ORDER.length : i;
}
