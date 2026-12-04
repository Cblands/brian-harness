import { useEffect, useMemo, useState } from 'react';
import type { InvokeRequest } from '@shared/ipc';
import type { GeneralSettings } from '@shared/types';
import { api } from '../../api';
import { importSummaryText } from '../../components/SetupCard';
import { ThemeSwitch } from '../../components/ThemeSwitch';
import { modelKey, parseModelKey, selectableModels, useData } from '../../stores/data';
import { ToolsCard } from './ToolsCard';

export function GeneralPanel() {
  const { accounts, models, providers, showError, notify } = useData();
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
      <div className="card stack">
        <strong>Appearance</strong>
        <ThemeSwitch />
      </div>
      <ToolsCard />
      <div className="card stack">
        <strong>Cheap model tier</strong>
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
      <div className="card stack">
        <strong>Share setup</strong>
        <span className="muted small">
          Export providers, models and prices, personas, and account names (no keys, logins, chats or usage) to a JSON file a teammate can import. Import merges
          by id; imported accounts need their own credentials.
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
    </div>
  );
}
