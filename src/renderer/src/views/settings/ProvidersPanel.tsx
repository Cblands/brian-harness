import { useState } from 'react';
import type { ProviderFamily, ProviderInfo } from '@shared/types';
import { api } from '../../api';
import { EditableText } from '../../components/EditableText';
import { useData } from '../../stores/data';

const PRESETS: { label: string; id: string; family: ProviderFamily; baseUrl: string }[] = [
  { label: 'OpenRouter', id: 'openrouter', family: 'openai', baseUrl: 'https://openrouter.ai/api/v1' },
  { label: 'Groq', id: 'groq', family: 'openai', baseUrl: 'https://api.groq.com/openai/v1' },
  { label: 'Ollama (local)', id: 'ollama', family: 'openai', baseUrl: 'http://localhost:11434/v1' },
  { label: 'Together', id: 'together', family: 'openai', baseUrl: 'https://api.together.xyz/v1' },
];

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);

export function ProvidersPanel() {
  const { providers, accounts, models, showError, loadProviders } = useData('providers', 'accounts', 'models', 'showError', 'loadProviders');
  const run = (p: Promise<unknown>) => p.then(loadProviders).catch(showError);
  return (
    <div>
      <p className="muted small">
        A provider is an endpoint that speaks the Anthropic or OpenAI API. Add OpenAI-compatible services (OpenRouter, Groq, Ollama, Azure, vLLM…) or an
        Anthropic-compatible proxy here, then add an API-key account and models for it. Subscriptions (CLI) only work with the built-in Anthropic and OpenAI
        providers.
      </p>
      <table>
        <thead>
          <tr>
            <th>Provider</th>
            <th>Protocol</th>
            <th>Base URL</th>
            <th className="num">Accounts</th>
            <th className="num">Models</th>
            <th>Enabled</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {providers.map((p) => (
            <ProviderRow
              key={p.id}
              p={p}
              accounts={accounts.filter((a) => a.provider === p.id).length}
              models={models.filter((m) => m.provider === p.id).length}
              run={run}
            />
          ))}
        </tbody>
      </table>
      <h2>Add provider</h2>
      <AddProvider onAdded={() => void loadProviders()} />
    </div>
  );
}

function ProviderRow({ p, accounts, models, run }: { p: ProviderInfo; accounts: number; models: number; run(p: Promise<unknown>): void }) {
  const [url, setUrl] = useState(p.baseUrl ?? '');
  return (
    <tr>
      <td>
        <EditableText
          className="strong"
          label="Provider name"
          value={p.label}
          onSave={(label) => run(api.invoke('providers:update', { id: p.id, patch: { label } }))}
        />{' '}
        <span className="muted small">{p.id}</span>
        {p.builtin && (
          <span className="chip" style={{ marginLeft: 6 }}>
            built in
          </span>
        )}
      </td>
      <td>{p.family === 'anthropic' ? 'Anthropic' : 'OpenAI'}</td>
      <td>
        <input
          style={{ width: '100%', minWidth: 220 }}
          placeholder={p.builtin ? 'official API' : 'https://…/v1'}
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          onBlur={() => {
            const next = url.trim() || null;
            if (next !== p.baseUrl) run(api.invoke('providers:update', { id: p.id, patch: { baseUrl: next } }));
          }}
        />
      </td>
      <td className="num">{accounts}</td>
      <td className="num">{models}</td>
      <td>
        <input type="checkbox" checked={p.enabled} onChange={(e) => run(api.invoke('providers:update', { id: p.id, patch: { enabled: e.target.checked } }))} />
      </td>
      <td>
        {!p.builtin && (
          <button
            className="danger"
            title={accounts || models ? 'Remove its accounts and models first' : 'Delete provider'}
            onClick={() => {
              if (confirm(`Delete provider ${p.label}?`)) run(api.invoke('providers:delete', { id: p.id }));
            }}
          >
            Delete
          </button>
        )}
      </td>
    </tr>
  );
}

/** `stay`: don't jump to Settings › Models afterwards (the onboarding wizard). */
export function AddProvider({ onAdded, stay }: { onAdded(): void; stay?: boolean }) {
  const { showError, navigate } = useData('showError', 'navigate');
  const [label, setLabel] = useState('');
  const [id, setId] = useState('');
  const [family, setFamily] = useState<ProviderFamily>('openai');
  const [baseUrl, setBaseUrl] = useState('');
  const effectiveId = id || slug(label);
  const create = async () => {
    try {
      await api.invoke('providers:create', { id: effectiveId, label: label.trim(), family, baseUrl: baseUrl.trim() || null });
      setLabel('');
      setId('');
      setBaseUrl('');
      onAdded();
      if (!stay) navigate({ view: 'settings', tab: 'models' });
    } catch (e) {
      showError(e);
    }
  };
  return (
    <div className="card stack">
      <div className="row wrap small">
        <span className="muted">Presets:</span>
        {PRESETS.map((p) => (
          <button
            key={p.id}
            onClick={() => {
              setLabel(p.label);
              setId(p.id);
              setFamily(p.family);
              setBaseUrl(p.baseUrl);
            }}
          >
            {p.label}
          </button>
        ))}
      </div>
      <div className="row wrap">
        <input placeholder="Name, e.g. OpenRouter" value={label} onChange={(e) => setLabel(e.target.value)} />
        <input placeholder={`id (${effectiveId || 'auto'})`} value={id} onChange={(e) => setId(slug(e.target.value))} style={{ width: 150 }} />
        <select value={family} onChange={(e) => setFamily(e.target.value as ProviderFamily)}>
          <option value="openai">OpenAI-compatible</option>
          <option value="anthropic">Anthropic-compatible</option>
        </select>
        <input placeholder="Base URL, e.g. https://host/v1" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} style={{ flex: 1, minWidth: 220 }} />
        <button className="primary" disabled={!label.trim() || !effectiveId || !baseUrl.trim()} onClick={() => void create()}>
          Add provider
        </button>
      </div>
    </div>
  );
}
