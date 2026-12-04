import { useEffect, useState } from 'react';
import type { InvokeRequest } from '@shared/ipc';
import type { ModelInfo } from '@shared/types';
import { api } from '../../api';
import { HowTo } from '../../components/HowTo';
import { modelKey, useData } from '../../stores/data';

export function ModelsPanel() {
  const { models, providers, accounts, showError, notify } = useData();
  const [filter, setFilter] = useState<string>('');
  const visible = filter ? models.filter((m) => m.provider === filter) : models;
  const apiAccounts = accounts.filter((a) => a.kind === 'api' && (!filter || a.provider === filter));
  const label = (id: string) => providers.find((p) => p.id === id)?.label ?? id;

  return (
    <div>
      <HowTo id="models" title="How models and prices work">
        <ul>
          <li>
            Prices are USD per million tokens and drive costs and budgets. Blank means unknown: turns are recorded as <i>unpriced</i>.
          </li>
          <li>Unticked models are hidden from pickers; deleting a model keeps past usage and messages intact.</li>
        </ul>
      </HowTo>
      <div className="row wrap" style={{ marginBottom: 8 }}>
        <select value={filter} onChange={(e) => setFilter(e.target.value)}>
          <option value="">All providers</option>
          {providers.map((p) => (
            <option key={p.id} value={p.id}>
              {p.label}
            </option>
          ))}
        </select>
        <span className="spacer" />
        {apiAccounts.length > 0 ? (
          <select
            value=""
            onChange={(e) => {
              if (!e.target.value) return;
              api
                .invoke('models:refresh', { accountId: e.target.value })
                .then((r) => notify(`${r.added} new model(s) found`))
                .catch(showError);
            }}
          >
            <option value="">Refresh from provider…</option>
            {apiAccounts.map((a) => (
              <option key={a.id} value={a.id}>
                via {a.label} ({label(a.provider)})
              </option>
            ))}
          </select>
        ) : (
          <span className="muted small">Add an API-key account to refresh model lists.</span>
        )}
      </div>
      <table>
        <thead>
          <tr>
            <th>Model</th>
            <th>Provider</th>
            <th className="num">Input</th>
            <th className="num">Output</th>
            <th className="num">Cache read</th>
            <th className="num">Cache write</th>
            <th className="num">Context</th>
            <th>On</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {visible.map((m) => (
            <ModelRow key={modelKey(m.provider, m.id)} m={m} providerLabel={label(m.provider)} />
          ))}
        </tbody>
      </table>
      <h2>Add model</h2>
      <AddModel defaultProvider={filter || providers[0]?.id || 'anthropic'} />
    </div>
  );
}

type PriceField = 'inPrice' | 'outPrice' | 'cacheReadPrice' | 'cacheWritePrice';

function parseNum(raw: string, integer = false): number | null | 'invalid' {
  const t = raw.trim();
  if (t === '') return null;
  const v = Number(t);
  if (!Number.isFinite(v) || v < 0 || (integer && !Number.isInteger(v))) return 'invalid';
  return v;
}

function ModelRow({ m, providerLabel }: { m: ModelInfo; providerLabel: string }) {
  const { showError } = useData();
  const update = (patch: InvokeRequest<'models:update'>['patch']) => api.invoke('models:update', { provider: m.provider, id: m.id, patch }).catch(showError);
  const saveNum = (field: PriceField | 'contextWindow', raw: string) => {
    const v = parseNum(raw, field === 'contextWindow');
    if (v === 'invalid') return showError(new Error('Enter a number ≥ 0, or leave blank for unknown'));
    if (v === m[field]) return;
    void update({ [field]: field === 'contextWindow' && v === 0 ? null : v });
  };
  return (
    <tr style={m.enabled ? undefined : { opacity: 0.55 }}>
      <td>
        <input
          defaultValue={m.displayName}
          onBlur={(e) => e.target.value.trim() && e.target.value.trim() !== m.displayName && void update({ displayName: e.target.value.trim() })}
          style={{ width: 170 }}
        />
        <div className="muted small">
          {m.id} <span className="chip">{m.source}</span>
        </div>
      </td>
      <td>{providerLabel}</td>
      {(['inPrice', 'outPrice', 'cacheReadPrice', 'cacheWritePrice'] as const).map((f) => (
        <td key={f} className="num">
          <input className="price" defaultValue={m[f] ?? ''} placeholder="?" onBlur={(e) => saveNum(f, e.target.value)} />
        </td>
      ))}
      <td className="num">
        <input
          className="price"
          style={{ width: 90 }}
          defaultValue={m.contextWindow ?? ''}
          placeholder="?"
          onBlur={(e) => saveNum('contextWindow', e.target.value)}
        />
      </td>
      <td>
        <input type="checkbox" checked={m.enabled} onChange={(e) => void update({ enabled: e.target.checked })} />
      </td>
      <td>
        <button
          className="danger"
          onClick={() => {
            if (confirm(`Delete ${m.displayName}? Past messages and usage keep the model id.`))
              api.invoke('models:delete', { provider: m.provider, id: m.id }).catch(showError);
          }}
        >
          Delete
        </button>
      </td>
    </tr>
  );
}

function AddModel({ defaultProvider }: { defaultProvider: string }) {
  const { providers, showError } = useData();
  const [provider, setProvider] = useState(defaultProvider);
  useEffect(() => setProvider(defaultProvider), [defaultProvider]);
  const [id, setId] = useState('');
  const [name, setName] = useState('');
  const [prices, setPrices] = useState<Record<PriceField | 'contextWindow', string>>({
    inPrice: '',
    outPrice: '',
    cacheReadPrice: '',
    cacheWritePrice: '',
    contextWindow: '',
  });
  const create = async () => {
    const nums = Object.fromEntries(Object.entries(prices).map(([k, v]) => [k, parseNum(v, k === 'contextWindow')]));
    if (Object.values(nums).includes('invalid')) return showError(new Error('Prices and context must be numbers ≥ 0'));
    try {
      await api.invoke('models:create', {
        provider,
        id: id.trim(),
        displayName: name.trim() || id.trim(),
        inPrice: nums.inPrice as number | null,
        outPrice: nums.outPrice as number | null,
        cacheReadPrice: nums.cacheReadPrice as number | null,
        cacheWritePrice: nums.cacheWritePrice as number | null,
        contextWindow: (nums.contextWindow as number | null) || null,
      });
      setId('');
      setName('');
      setPrices({ inPrice: '', outPrice: '', cacheReadPrice: '', cacheWritePrice: '', contextWindow: '' });
    } catch (e) {
      showError(e);
    }
  };
  return (
    <div className="card row wrap">
      <select value={provider} onChange={(e) => setProvider(e.target.value)}>
        {providers.map((p) => (
          <option key={p.id} value={p.id}>
            {p.label}
          </option>
        ))}
      </select>
      <input placeholder="Model id (exact API name)" value={id} onChange={(e) => setId(e.target.value)} />
      <input placeholder="Display name" value={name} onChange={(e) => setName(e.target.value)} />
      {(
        [
          ['inPrice', 'in $/M'],
          ['outPrice', 'out $/M'],
          ['cacheReadPrice', 'cache r'],
          ['cacheWritePrice', 'cache w'],
          ['contextWindow', 'context'],
        ] as const
      ).map(([k, ph]) => (
        <input key={k} className="price" placeholder={ph} value={prices[k]} onChange={(e) => setPrices({ ...prices, [k]: e.target.value })} />
      ))}
      <button className="primary" disabled={!id.trim()} onClick={() => void create()}>
        Add model
      </button>
    </div>
  );
}
