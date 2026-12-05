import { useCallback, useEffect, useState } from 'react';
import type { MetricsBreakdownRow, MetricsSummary } from '@shared/types';
import { api } from '../api';
import { useData } from '../stores/data';
import type { InboxLearnRow } from '@shared/types';
import type { OnboardingMetrics } from '@shared/onboarding';
import type { BrainMetrics } from '@shared/brain';

type Range = '7d' | '30d' | '90d' | 'all';
const RANGE_DAYS: Record<Exclude<Range, 'all'>, number> = { '7d': 7, '30d': 30, '90d': 90 };
const AREA_LABEL: Record<string, string> = {
  chat: 'Chat',
  setup: 'Setup',
  agents: 'Agents',
  brain: 'Brain',
  comms: 'Slack & email',
  oncall: 'On-call',
  pipelines: 'Pipelines',
  code: 'Code',
};

/** Activity in the harness itself (not tokens or cost — that's Usage). */
export function MetricsView() {
  const { showError, navigate } = useData('showError', 'navigate');
  const [range, setRange] = useState<Range>('30d');
  const [by, setBy] = useState<'provider' | 'account' | 'model'>('provider');
  const [m, setM] = useState<MetricsSummary | null>(null);

  const load = useCallback(() => {
    const to = Date.now();
    const from = range === 'all' ? null : to - RANGE_DAYS[range] * 86_400_000;
    api.invoke('metrics:summary', { from, to }).then(setM).catch(showError);
  }, [range, showError]);

  useEffect(() => {
    load();
    const offs = [api.on('usage:changed', load), api.on('conversations:changed', load), api.on('inbox:changed', load)];
    return () => offs.forEach((off) => off());
  }, [load]);

  const pct = (v: number) => `${Math.round(v * 100)}%`;
  const derived = m
    ? [
        m.derived.daysActivePerWeek !== null && ['Days active per week', m.derived.daysActivePerWeek.toFixed(1)],
        m.derived.draftAcceptanceRate !== null && ['Draft acceptance (sent unedited)', pct(m.derived.draftAcceptanceRate)],
        m.derived.medianTimeToFirstFindingMs !== null && ['Median time to first finding', formatDuration(m.derived.medianTimeToFirstFindingMs)],
        m.derived.proposals && ['Proposals approved / rejected', `${m.derived.proposals.approved} / ${m.derived.proposals.rejected}`],
        m.derived.reviewPrecision !== null && ['Review precision (validator confirmed / judged)', pct(m.derived.reviewPrecision)],
        m.derived.pipelines && [
          'Pipelines converged / gave up (fix cycles)',
          `${m.derived.pipelines.converged} / ${m.derived.pipelines.gaveUp} (${m.derived.pipelines.fixCycles})`,
        ],
      ].filter((x): x is [string, string] => !!x)
    : [];

  return (
    <div className="page">
      <div className="row">
        <h1 style={{ margin: 0 }}>Metrics</h1>
        <span className="spacer" />
        <div className="tabs" role="radiogroup" aria-label="Range">
          {(['7d', '30d', '90d', 'all'] as const).map((r) => (
            <button key={r} role="radio" aria-checked={r === range} className={r === range ? 'active' : ''} onClick={() => setRange(r)}>
              {r === 'all' ? 'All' : r}
            </button>
          ))}
        </div>
      </div>
      <p className="muted small">
        How much the harness itself gets used. For tokens and cost see{' '}
        <button className="link" onClick={() => navigate({ view: 'usage' })}>
          Usage
        </button>
        .
      </p>

      <div className="tiles">
        {m?.tiles.map((t) => (
          <div key={t.key} className="card tile" data-key={t.key} title={t.hint}>
            <div className="tile-value">{t.display ?? t.value}</div>
            <div className="muted small">{t.label}</div>
          </div>
        ))}
      </div>

      {derived.length > 0 && (
        <>
          <h2>Rates</h2>
          <table>
            <tbody>
              {derived.map(([label, value]) => (
                <tr key={label}>
                  <td>{label}</td>
                  <td className="num">{value}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}

      <div className="row" style={{ marginTop: 20 }}>
        <h2 style={{ margin: 0 }}>Turns by</h2>
        <div className="tabs">
          {(['provider', 'account', 'model'] as const).map((b) => (
            <button key={b} className={b === by ? 'active' : ''} onClick={() => setBy(b)}>
              {b}
            </button>
          ))}
        </div>
      </div>
      <Breakdown rows={m?.breakdowns[by] ?? []} />

      {m && <BrainPanel from={m.from} to={m.to} />}
      <InboxPanel />

      <h2>Events</h2>
      <table className="events">
        <thead>
          <tr>
            <th>Event</th>
            <th>Area</th>
            <th className="num">Count</th>
            <th>Over the range</th>
          </tr>
        </thead>
        <tbody>
          {m?.kinds.map((k) => {
            const max = Math.max(1, ...k.buckets);
            return (
              <tr key={k.kind} data-kind={k.kind} className={k.count ? '' : 'zero'}>
                <td>
                  <code>{k.kind}</code>
                </td>
                <td className="muted small">{AREA_LABEL[k.area]}</td>
                <td className="num">{k.count}</td>
                <td>
                  <div className="strip" title={k.buckets.join(' · ')}>
                    {k.buckets.map((b, i) => (
                      <div key={i} style={{ height: `${b ? Math.max(12, (b / max) * 100) : 0}%` }} />
                    ))}
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {m && (
        <p className="muted small">
          {new Date(m.from).toLocaleDateString()} – {new Date(m.to).toLocaleDateString()}, 12 equal buckets.
        </p>
      )}
    </div>
  );
}

function Breakdown({ rows }: { rows: MetricsBreakdownRow[] }) {
  if (rows.length === 0)
    return (
      <div className="muted small" style={{ marginTop: 8 }}>
        No chat turns or agent runs in this range.
      </div>
    );
  return (
    <table>
      <thead>
        <tr>
          <th />
          <th className="num">Chat turns</th>
          <th className="num">Agent runs</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.key}>
            <td>{r.label}</td>
            <td className="num">{r.chatTurns}</td>
            <td className="num">{r.agentRuns}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function formatDuration(ms: number): string {
  if (ms < 60_000) return `${Math.round(ms / 1000)}s`;
  if (ms < 3_600_000) return `${Math.round(ms / 60_000)}m`;
  return `${(ms / 3_600_000).toFixed(1)}h`;
}

/** Brain: notes, retrievals, caching and trimming savings, background work. */
function BrainPanel({ from, to }: { from: number | null; to: number }) {
  const [b, setB] = useState<BrainMetrics | null>(null);
  useEffect(() => {
    api
      .invoke('brain:metrics', { from, to })
      .then(setB)
      .catch(() => {});
  }, [from, to]);
  if (!b) return null;
  const n = (v: number) => v.toLocaleString('en-US');
  const rows: [string, string][] = [
    [
      'Notes by kind',
      Object.entries(b.notesByKind)
        .map(([k, v]) => `${k} ${v}`)
        .join(' · ') || '—',
    ],
    ['Auto-context retrievals', `${n(b.retrievals)} (${b.retrievalsPerDay.toFixed(b.retrievalsPerDay < 1 ? 2 : 1)} a day)`],
    ['Average tokens added per retrieval', b.avgTokensInjected === null ? '—' : n(b.avgTokensInjected)],
    ['Prompt cache hit (all input)', b.cacheHitPct === null ? '—' : `${Math.round(b.cacheHitPct * 100)}%`],
    ['Saved by caching (estimate)', `≈ ${n(b.tokensSavedByCaching)} input tokens${b.usdSavedByCaching ? ` · $${b.usdSavedByCaching.toFixed(2)}` : ''}`],
    ['Saved by trimming (left out of turns)', `${n(b.tokensSavedByTrimming)} tokens over ${n(b.trimmedTurns)} turns`],
    [
      'Consolidation: runs · merged · deleted · suggestions',
      `${b.consolidation.runs} · ${b.consolidation.merged} · ${b.consolidation.deleted} · ${b.consolidation.suggestions}`,
    ],
    ['Digests refreshed', n(b.digestsRefreshed)],
    ['Episodic notes written · nothing new', `${b.episodic.written} · ${b.episodic.nothingNew}`],
    ['Voice exemplars kept · profile lines applied', `${b.exemplars} · ${b.profileSuggestionsApplied}`],
  ];
  return (
    <>
      <h2>Brain</h2>
      <table className="events" data-testid="brain-metrics">
        <tbody>
          {rows.map(([k, v]) => (
            <tr key={k}>
              <td>{k}</td>
              <td className="num">{v}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}

/** Inbox: per kind over 30 days, raised vs opened vs resolved without opening. */
function InboxPanel() {
  const [rows, setRows] = useState<InboxLearnRow[]>([]);
  const [setup, setSetup] = useState<OnboardingMetrics | null>(null);
  useEffect(() => {
    api
      .invoke('inbox:learn')
      .then(setRows)
      .catch(() => {});
    api
      .invoke('onboarding:metrics')
      .then(setSetup)
      .catch(() => {});
  }, []);
  return (
    <>
      <h2>Inbox (last 30 days)</h2>
      {setup && setup.steps.length > 0 && <OnboardingTile m={setup} />}
      {rows.length === 0 ? (
        <div className="muted small">Nothing raised yet.</div>
      ) : (
        <table className="events" data-testid="inbox-learn">
          <thead>
            <tr>
              <th>Kind</th>
              <th className="num">Raised</th>
              <th className="num">Opened</th>
              <th className="num">Resolved unopened</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.kind}>
                <td>{r.kind.replace(/_/g, ' ')}</td>
                <td className="num">{r.raised}</td>
                <td className="num">
                  {r.opened} <span className="muted small">({Math.round((r.opened / r.raised) * 100)}%)</span>
                </td>
                <td className="num">{r.resolvedUnopened}</td>
                <td className="small muted">{r.suggest ? 'rarely opened: consider Activity or Off (Settings › GitHub)' : ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}

/** Onboarding: shown once the wizard has recorded anything. */
function OnboardingTile({ m }: { m: OnboardingMetrics }) {
  const mins = m.medianElapsedMs === null ? null : Math.max(1, Math.round(m.medianElapsedMs / 60_000));
  return (
    <div className="card stack small" data-testid="onboarding-tile" style={{ marginBottom: 12 }}>
      <strong>Onboarding</strong>
      <span>
        {m.finished} finished{m.started ? ` of ${m.started} started` : ''}
        {mins !== null ? ` · median ${mins} min` : ''}
      </span>
      <span className="muted">
        {m.steps
          .map((s) => `${s.step}: ${s.done} done, ${s.skipped} skipped${s.testOk || s.testFailed ? `, tests ${s.testOk} ok / ${s.testFailed} failed` : ''}`)
          .join(' · ')}
      </span>
    </div>
  );
}
