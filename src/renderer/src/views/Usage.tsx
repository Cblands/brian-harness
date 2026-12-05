import { useEffect, useState } from 'react';
import type { BudgetPeriod, UsageAccountSummary } from '@shared/types';
import { api, cacheHitPct, formatRelative, formatTime, formatTokens, formatUsd } from '../api';
import { useIpcQuery } from '../hooks/useIpcQuery';
import { LimitBars } from '../components/LimitBars';
import { useData, useDataSelector } from '../stores/data';

export function UsageView({ focusId }: { focusId?: string }) {
  const { showError, accounts, navigate } = useData('showError', 'accounts', 'navigate');
  const [period, setPeriod] = useState<BudgetPeriod>('month');
  const { data: summary, reload: load } = useIpcQuery('usage:summary', { args: { period }, on: ['usage:changed', 'accounts:changed'], onError: showError });

  useEffect(() => {
    const t = setInterval(load, 60_000); // keep cooldown / reset countdowns fresh
    return () => clearInterval(t);
  }, [load]);

  const label = (id: string | null) => accounts.find((a) => a.id === id)?.label ?? '—';
  const total = summary?.accounts.reduce((n, a) => n + Object.values(a.costBySource).reduce((x, y) => x + y, 0), 0) ?? 0;

  return (
    <div className="page">
      <div className="row">
        <h1 style={{ margin: 0 }}>Usage</h1>
        <span className="spacer" />
        <SyncButton />
        <div className="tabs">
          {(['day', 'week', 'month'] as const).map((p) => (
            <button key={p} className={p === period ? 'active' : ''} onClick={() => setPeriod(p)}>
              {p === 'day' ? 'Today' : p === 'week' ? 'This week' : 'This month'}
            </button>
          ))}
        </div>
      </div>
      <p className="muted small">
        {formatUsd(total)} since {summary ? new Date(summary.since).toLocaleDateString() : '…'}. Subscription costs are API-equivalent (claude reports it; codex
        is estimated from Settings › Models prices) and count toward that account's budget.
      </p>

      <h2>Accounts</h2>
      <table>
        <thead>
          <tr>
            <th>Account</th>
            <th className="num">Turns</th>
            <th className="num">In / out</th>
            <th className="num">Cache r / w</th>
            <th className="num" title="Input tokens read from the prompt cache">
              Cache hit
            </th>
            <th className="num">Cost</th>
            <th>Budget (its own period)</th>
            <th>Limits</th>
          </tr>
        </thead>
        <tbody>
          {summary?.accounts.map((a) => (
            <AccountRow
              key={a.accountId}
              a={a}
              focused={a.accountId === focusId}
              onOpen={() => navigate({ view: 'settings', tab: 'accounts', accountId: a.accountId })}
            />
          ))}
        </tbody>
      </table>
      {summary && summary.accounts.length === 0 && <div className="muted small">No accounts yet.</div>}

      <h2>By model</h2>
      <table>
        <thead>
          <tr>
            <th>Model</th>
            <th className="num">Turns</th>
            <th className="num">In</th>
            <th className="num">Out</th>
            <th className="num" title="Input tokens read from the prompt cache">
              Cache hit
            </th>
            <th className="num">Cost</th>
          </tr>
        </thead>
        <tbody>
          {summary?.models.map((m) => (
            <tr key={m.modelId}>
              <td>{m.modelId}</td>
              <td className="num">{m.turns}</td>
              <td className="num">{formatTokens(m.input)}</td>
              <td className="num">{formatTokens(m.output)}</td>
              <td className="num">{cacheHitPct(m)}</td>
              <td className="num">{formatUsd(m.costUsd)}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <h2>Recent turns</h2>
      <table>
        <thead>
          <tr>
            <th>When</th>
            <th>Account</th>
            <th>Model</th>
            <th className="num">In / out</th>
            <th className="num">Cost</th>
            <th>Source</th>
          </tr>
        </thead>
        <tbody>
          {summary?.recent.map((e) => (
            <tr
              key={e.id}
              style={{ cursor: e.conversationId ? 'pointer' : undefined }}
              onClick={() => e.conversationId && navigate({ view: 'chat', conversationId: e.conversationId, messageId: e.messageId ?? undefined })}
            >
              <td>{formatTime(e.createdAt)}</td>
              <td>{label(e.accountId)}</td>
              <td>{e.modelId ?? 'default'}</td>
              <td className="num">
                {formatTokens(e.input + e.cacheRead + e.cacheWrite)} / {formatTokens(e.output)}
              </td>
              <td className="num">{formatUsd(e.costUsd)}</td>
              <td>
                <span className={`chip ${e.costSource === 'unpriced' ? 'warn' : ''}`}>{e.costSource}</span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <p className="small">
        <button className="link" onClick={() => navigate({ view: 'settings', tab: 'models' })}>
          Edit prices → Settings › Models
        </button>
        {' · '}
        <button className="link" onClick={() => navigate({ view: 'metrics' })}>
          Activity → Metrics
        </button>
      </p>
    </div>
  );
}

/** Pulls live plan limits (and admin-key spend) for every account now. */
export function SyncButton() {
  const { showError, notify, accounts } = useData('showError', 'notify', 'accounts');
  const [busy, setBusy] = useState(false);
  const last = Math.max(0, ...accounts.map((a) => a.usageSync?.syncedAt ?? 0));
  return (
    <span className="row small">
      {last > 0 && <span className="muted">synced {formatRelative(last)}</span>}
      <button
        disabled={busy}
        onClick={() => {
          setBusy(true);
          api
            .invoke('usage:sync')
            .then((r) => {
              const failed = r.filter((x) => x.status === 'error').length;
              notify(failed ? `Synced ${r.length - failed} of ${r.length} accounts; ${failed} failed (see Limits)` : `Synced ${r.length} accounts`);
            })
            .catch(showError)
            .finally(() => setBusy(false));
        }}
      >
        {busy ? 'Syncing…' : 'Sync usage'}
      </button>
    </span>
  );
}

function AccountRow({ a, focused, onOpen }: { a: UsageAccountSummary; focused: boolean; onOpen(): void }) {
  const view = useDataSelector((s) => s.accounts.find((x) => x.id === a.accountId));
  const cost = Object.values(a.costBySource).reduce((x, y) => x + y, 0);
  const pct = a.budgetUsd ? Math.min(1, a.periodSpendUsd / a.budgetUsd) : 0;
  const barClass = pct >= 1 ? 'danger' : pct >= 0.8 ? 'warn' : '';
  return (
    <tr style={focused ? { background: 'var(--bg-hover)' } : undefined}>
      <td>
        <button className="link" onClick={onOpen}>
          {a.label}
        </button>
        <div className="muted small">
          {a.provider} · {a.kind === 'cli' ? 'subscription' : 'API'}
        </div>
      </td>
      <td className="num">{a.turns}</td>
      <td className="num">
        {formatTokens(a.input)} / {formatTokens(a.output)}
      </td>
      <td className="num">
        {formatTokens(a.cacheRead)} / {formatTokens(a.cacheWrite)}
      </td>
      <td className="num">{cacheHitPct(a)}</td>
      <td
        className="num"
        title={Object.entries(a.costBySource)
          .map(([k, v]) => `${k}: ${formatUsd(v)}`)
          .join('\n')}
      >
        {formatUsd(cost)}
      </td>
      <td style={{ minWidth: 160 }}>
        {a.budgetUsd ? (
          <>
            <div className={`bar ${barClass}`}>
              <div style={{ width: `${pct * 100}%` }} />
            </div>
            <div className="small muted">
              {formatUsd(a.periodSpendUsd)} / {formatUsd(a.budgetUsd)} per {a.budgetPeriod} ({Math.round((a.periodSpendUsd / a.budgetUsd) * 100)}%)
            </div>
          </>
        ) : (
          <span className="muted small">no budget</span>
        )}
      </td>
      <td className="small" style={{ minWidth: 260 }}>
        {a.cooldownUntil && <div className="chip warn">cooldown, retry {formatRelative(a.cooldownUntil)}</div>}
        {view ? <LimitBars account={view} compact /> : <span className="muted">—</span>}
      </td>
    </tr>
  );
}
