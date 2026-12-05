import { useEffect, useMemo, useState } from 'react';
import type { InvokeRequest } from '@shared/ipc';
import type { GeneralSettings } from '@shared/types';
import { api } from '../../api';
import { DangerZone } from '../../components/DangerZone';
import { importSummaryText } from '../../components/SetupCard';
import { ThemeSwitch } from '../../components/ThemeSwitch';
import { modelKey, parseModelKey, selectableModels, useData } from '../../stores/data';
import { HistoryCard } from './HistoryCard';
import { ToolsCard } from './ToolsCard';

export function GeneralPanel() {
  const { accounts, models, providers, showError, notify, navigate } = useData('accounts', 'models', 'providers', 'showError', 'notify', 'navigate');
  const [g, setG] = useState<GeneralSettings | null>(null);
  useEffect(() => {
    api.invoke('settings:getGeneral').then(setG).catch(showError);
  }, [showError]);
  const cheapModels = useMemo(() => selectableModels(models, providers), [models, providers]);
  if (!g) return null;
  const save = (patch: NonNullable<InvokeRequest<'settings:setGeneral'>>) => api.invoke('settings:setGeneral', patch).then(setG).catch(showError);
  const openaiApiAccounts = accounts.filter((a) => a.kind === 'api' && a.family === 'openai');
  const cheapKey = g.cheapProviderId && g.cheapModelId ? modelKey(g.cheapProviderId, g.cheapModelId) : '';

  return (
    <div className="stack" style={{ maxWidth: 720 }}>
      <div className="card row" data-testid="run-setup-again">
        <div className="stack" style={{ gap: 2 }}>
          <strong>Setup</strong>
          <span className="muted small">The guided setup, from step 1 with your current settings filled in (connected steps can be skipped past).</span>
        </div>
        <span className="spacer" />
        <button
          className="nowrap"
          onClick={() =>
            api
              .invoke('onboarding:restart')
              .then(() => navigate({ view: 'onboarding' }))
              .catch(showError)
          }
        >
          Run setup again
        </button>
      </div>
      <div className="card stack">
        <strong>Appearance</strong>
        <ThemeSwitch />
      </div>
      <ToolsCard />
      <div className="card stack" data-testid="quiet-hours">
        <strong>Quiet hours</strong>
        <span className="muted small">No banners in quiet hours; items still arrive in the Inbox and the badge still counts them.</span>
        <div className="row wrap small">
          <label className="row">
            <input type="checkbox" checked={g.quietHours.enabled} onChange={(e) => void save({ quietHours: { ...g.quietHours, enabled: e.target.checked } })} />
            Quiet from
          </label>
          <input
            aria-label="Quiet hours start"
            type="time"
            value={g.quietHours.start}
            onChange={(e) => e.target.value && void save({ quietHours: { ...g.quietHours, start: e.target.value } })}
          />
          to
          <input
            aria-label="Quiet hours end"
            type="time"
            value={g.quietHours.end}
            onChange={(e) => e.target.value && void save({ quietHours: { ...g.quietHours, end: e.target.value } })}
          />
          <label className="row">
            <input
              type="checkbox"
              checked={g.quietHours.weekends}
              onChange={(e) => void save({ quietHours: { ...g.quietHours, weekends: e.target.checked } })}
            />
            and all weekend
          </label>
        </div>
      </div>
      <div className="card stack">
        <strong>Usage sync and failover</strong>
        <span className="muted small">
          Subscription limits are read from each account (Claude Code reports every window with each reply; Codex from its last reported limits) and admin keys
          report API spend. Auto account selection skips a subscription once it reaches the threshold on a limit that applies to the model, and prefers the one
          with the most headroom.
        </span>
        <div className="row wrap small">
          <label className="row">
            Sync every
            <select value={g.usageSyncMinutes} onChange={(e) => void save({ usageSyncMinutes: Number(e.target.value) })}>
              {[...new Set([0, 60, 360, 720, 1440, g.usageSyncMinutes])]
                .sort((a, b) => a - b)
                .map((m) => (
                  <option key={m} value={m}>
                    {m === 0 ? 'never (manual only)' : m === 1440 ? 'day' : m % 60 === 0 ? `${m / 60} h` : `${m} min`}
                  </option>
                ))}
            </select>
          </label>
          <label
            className="row"
            title="Claude Code no longer prints limits in /usage; they arrive with each reply. For a Claude account Brian hasn't used since the last sync, this spends one tiny Haiku turn to read them (at most once per sync interval; Sync usage checks now)."
          >
            <input type="checkbox" checked={g.claudeUsageProbe} onChange={(e) => void save({ claudeUsageProbe: e.target.checked })} />
            Check idle Claude accounts (one tiny Haiku turn)
          </label>
          <label className="row">
            Skip subscriptions at
            <select value={g.limitSkipThreshold} onChange={(e) => void save({ limitSkipThreshold: Number(e.target.value) })}>
              {[0.8, 0.9, 0.95, 0.98, 1].map((t) => (
                <option key={t} value={t}>
                  {t === 1 ? '100% (only when exhausted)' : `${Math.round(t * 100)}% used`}
                </option>
              ))}
            </select>
          </label>
        </div>
      </div>
      <div className="card stack">
        <strong>Cheap model tier</strong>
        <span className="muted small">Used for the brain's background work: digests, notes on what was learned and the nightly consolidation.</span>
        <div className="row wrap">
          <select
            value={cheapKey}
            onChange={(e) => {
              const k = parseModelKey(e.target.value);
              void save({ cheapProviderId: k?.providerId ?? null, cheapModelId: k?.modelId ?? null });
            }}
          >
            <option value="">None</option>
            {cheapModels.map((m) => (
              <option key={modelKey(m.provider, m.id)} value={modelKey(m.provider, m.id)}>
                {m.displayName} ({providers.find((p) => p.id === m.provider)?.label ?? m.provider})
              </option>
            ))}
          </select>
          <select value={g.cheapModelAccountId ?? ''} onChange={(e) => void save({ cheapModelAccountId: e.target.value || null })}>
            <option value="">Auto account</option>
            {accounts
              .filter((a) => a.provider === g.cheapProviderId)
              .map((a) => (
                <option key={a.id} value={a.id}>
                  {a.label}
                </option>
              ))}
          </select>
        </div>
      </div>
      <div className="card stack">
        <strong>Embeddings account</strong>
        <span className="muted small">An OpenAI-compatible API account that embeds brain notes, so brain search also matches by meaning.</span>
        <select value={g.embeddingAccountId ?? ''} onChange={(e) => void save({ embeddingAccountId: e.target.value || null })}>
          <option value="">None</option>
          {openaiApiAccounts.map((a) => (
            <option key={a.id} value={a.id}>
              {a.label}
            </option>
          ))}
        </select>
      </div>
      <div className="card stack">
        <strong>Data</strong>
        <div className="row wrap">
          <code className="small" style={{ flex: 1, wordBreak: 'break-all' }}>
            {g.dataDir}
          </code>
          <button onClick={() => void api.invoke('app:openDataFolder').catch(showError)}>Open data folder</button>
        </div>
      </div>
      <HistoryCard />
      <div className="card stack">
        <strong>Share setup</strong>
        <span className="muted small">
          Export providers, models and prices, personas, account names and the autonomy level of every task kind (no keys, logins, chats or usage) to a JSON
          file a teammate can import. Import shows what the file would change before anything is written, merges by id, and asks again before it raises an
          autonomy level; imported accounts need their own credentials.
        </span>
        <div className="row">
          <button
            onClick={() =>
              api
                .invoke('config:export')
                .then((r) => r && notify(`Exported to ${r.path}`))
                .catch(showError)
            }
          >
            Export config…
          </button>
          <button
            onClick={() =>
              api
                .invoke('config:import')
                .then((r) => r && notify(importSummaryText(r.summary)))
                .catch(showError)
            }
          >
            Import config…
          </button>
        </div>
      </div>
      <DangerZone />
    </div>
  );
}
