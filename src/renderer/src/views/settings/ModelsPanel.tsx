import { useEffect, useState } from 'react';
import type { InvokeRequest } from '@shared/ipc';
import type { GeneralSettings, ModelInfo } from '@shared/types';
import { api, formatRelative } from '../../api';
import { HowTo } from '../../components/HowTo';
import { modelKey, useData } from '../../stores/data';

export function ModelsPanel({ addedSince }: { addedSince?: number }) {
  const { models, providers, accounts, showError, notify } = useData('models', 'providers', 'accounts', 'showError', 'notify');
  const [filter, setFilter] = useState<string>('');
  const [onlyNew, setOnlyNew] = useState(!!addedSince);
  const [g, setG] = useState<GeneralSettings | null>(null);
  useEffect(() => {
    api.invoke('settings:getGeneral').then(setG).catch(showError);
  }, [showError]);
  useEffect(() => setOnlyNew(!!addedSince), [addedSince]);
  const isNew = (m: ModelInfo) => !!addedSince && !!m.addedAt && m.addedAt >= addedSince;
  const visible = (filter ? models.filter((m) => m.provider === filter) : models).filter((m) => !onlyNew || isNew(m));
  const apiAccounts = accounts.filter((a) => a.kind === 'api' && (!filter || a.provider === filter));
  const label = (id: string) => providers.find((p) => p.id === id)?.label ?? id;

  return (
    <div>
      <HowTo id="models" title="How models and prices work">
        <ul>
          <li>
            Prices are USD per million tokens and drive costs and budgets. Blank means unknown: turns are recorded as <i>unpriced</i>.
          </li>
          <li>
            <b>Price source</b>: <i>bundle &lt;date&gt;</i> = the price table that ships with Brian (hover for its source); these update with new releases.{' '}
            <i>you</i> = you edited it, and Brian never overwrites it. When the shipped table has a different price for a model you edited, the row says{' '}
            <i>bundle differs</i>, with <b>use bundle price</b> to switch back.
          </li>
          <li>
            <b>New models</b>: Brian checks each provider&apos;s model list (weekly by default; <b>Check now</b> runs it). New models arrive <b>switched off</b>
            , so pickers stay tidy, and are marked <i>new</i>; turn on the ones you want. An Inbox item tells you when there are new ones.
          </li>
          <li>
            <b>No longer listed</b>: the provider dropped it. It stays here with its history, and leaves the pickers after 30 days.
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
        {addedSince && (
          <label className="row small">
            <input type="checkbox" checked={onlyNew} onChange={(e) => setOnlyNew(e.target.checked)} />
            Only models added by the last check
          </label>
        )}
        <span className="spacer" />
        {g && (
          <span className="row small" data-testid="models-schedule">
            Check for new models
            <select
              value={g.modelsRefreshDays}
              onChange={(e) =>
                void api
                  .invoke('settings:setGeneral', { modelsRefreshDays: Number(e.target.value) })
                  .then(setG)
                  .catch(showError)
              }
            >
              {[0, 1, 7, 14, 30].map((d) => (
                <option key={d} value={d}>
                  {d === 0 ? 'never' : d === 1 ? 'daily' : d === 7 ? 'weekly' : `every ${d} days`}
                </option>
              ))}
            </select>
            {g.modelsLastRefreshAt ? <span className="muted">last {formatRelative(g.modelsLastRefreshAt)}</span> : null}
            <button
              onClick={() =>
                void api
                  .invoke('models:checkNow')
                  .then((r) => {
                    notify(`${r.added} new, ${r.deprecated} gone${r.error ? ` (${r.error})` : ''}`);
                    return api.invoke('settings:getGeneral').then(setG);
                  })
                  .catch(showError)
              }
            >
              Check now
            </button>
          </span>
        )}
        {apiAccounts.length > 0 ? (
          <select
            value=""
            onChange={(e) => {
              if (!e.target.value) return;
              api
                .invoke('models:refresh', { accountId: e.target.value })
                .then((r) => notify(`${r.added} new model(s) found (added disabled)${r.deprecated ? `, ${r.deprecated} no longer listed` : ''}`))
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
            <th>Price source</th>
            <th>On</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {visible.map((m) => (
            <ModelRow key={modelKey(m.provider, m.id)} m={m} providerLabel={label(m.provider)} highlight={isNew(m)} />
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

function ModelRow({ m, providerLabel, highlight }: { m: ModelInfo; providerLabel: string; highlight?: boolean }) {
  const { showError } = useData('showError');
  const update = (patch: InvokeRequest<'models:update'>['patch']) => api.invoke('models:update', { provider: m.provider, id: m.id, patch }).catch(showError);
  const saveNum = (field: PriceField | 'contextWindow', raw: string) => {
    const v = parseNum(raw, field === 'contextWindow');
    if (v === 'invalid') return showError(new Error('Enter a number ≥ 0, or leave blank for unknown'));
    if (v === m[field]) return;
    void update({ [field]: field === 'contextWindow' && v === 0 ? null : v });
  };
  return (
    <tr className={highlight ? 'highlight' : undefined} style={m.enabled || highlight ? undefined : { opacity: 0.55 }} data-model={m.id}>
      <td>
        <input
          defaultValue={m.displayName}
          onBlur={(e) => e.target.value.trim() && e.target.value.trim() !== m.displayName && void update({ displayName: e.target.value.trim() })}
          style={{ width: 170 }}
        />
        <div className="muted small">
          {m.id} <span className="chip">{m.source}</span>
          {highlight && <span className="chip accent">new</span>}
          {m.deprecatedAt && (
            <span
              className="chip warn"
              title={`No longer listed by the provider since ${new Date(m.deprecatedAt).toLocaleDateString()}; hidden from pickers after 30 days`}
            >
              no longer listed
            </span>
          )}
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
      <td className="small" data-testid="price-source">
        {m.priceSource === 'bundle' ? (
          <span title={m.bundle?.sourceUrl}>bundle {m.priceAsOf}</span>
        ) : m.priceSource === 'user' ? (
          'you'
        ) : (
          <span className="muted">unpriced</span>
        )}
        {m.bundle &&
          m.priceSource !== 'bundle' &&
          (m.bundle.inPrice !== m.inPrice ||
            m.bundle.outPrice !== m.outPrice ||
            m.bundle.cacheReadPrice !== m.cacheReadPrice ||
            m.bundle.cacheWritePrice !== m.cacheWritePrice) && (
            <div className="stack" style={{ gap: 0 }}>
              <span className="muted" data-testid="bundle-differs">
                bundle differs: ${m.bundle.inPrice} / ${m.bundle.outPrice} ({m.bundle.asOf})
              </span>
              <button className="link" onClick={() => void api.invoke('models:useBundlePrice', { provider: m.provider, id: m.id }).catch(showError)}>
                use bundle price
              </button>
            </div>
          )}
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
  const { providers, showError } = useData('providers', 'showError');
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
