import { useState } from 'react';
import type { AccountKind, AccountView, BudgetPeriod, ProviderInfo } from '@shared/types';
import { api, formatRelative, formatUsd } from '../api';
import { EditableText } from '../components/EditableText';
import { LimitBars } from '../components/LimitBars';
import { SyncButton } from './Usage';
import { useData } from '../stores/data';

/** Settings › Accounts. Grouped by provider; failover never leaves a provider. */
export function AccountsPanel({ focusId }: { focusId?: string }) {
  const { accounts, providers, backends, showError, loadAccounts } = useData('accounts', 'providers', 'backends', 'showError', 'loadAccounts');

  const move = (list: AccountView[], idx: number, dir: -1 | 1) => {
    const ids = list.map((a) => a.id);
    const j = idx + dir;
    if (j < 0 || j >= ids.length) return;
    [ids[idx], ids[j]] = [ids[j]!, ids[idx]!];
    api.invoke('accounts:reorder', { ids }).then(loadAccounts).catch(showError);
  };

  const groups = providers.map((p) => ({ provider: p, list: accounts.filter((a) => a.provider === p.id) })).filter((g) => g.list.length > 0);

  return (
    <div>
      <p className="muted small">
        Failover order within a provider: the account picked for a turn first, then subscriptions in the order below, then API keys. Accounts in cooldown, over
        budget, disabled or without credentials are skipped. Failover never changes provider.
      </p>
      <div className="row wrap small" style={{ marginBottom: 12 }}>
        <SyncButton />
        {backends.map((b) => (
          <span key={b.id} className={`chip ${b.available ? 'ok' : 'danger'}`} title={b.detail}>
            {b.id}: {b.available ? 'ready' : b.detail}
          </span>
        ))}
      </div>
      {groups.map(({ provider, list }) => {
        const cli = list.filter((a) => a.kind === 'cli');
        const keys = list.filter((a) => a.kind === 'api');
        return (
          <section key={provider.id}>
            <h2>
              {provider.label} {!provider.enabled && <span className="chip warn">provider disabled</span>}
            </h2>
            <div className="stack">
              {[...cli, ...keys].map((a) => {
                const peers = a.kind === 'cli' ? cli : keys;
                const i = peers.indexOf(a);
                return <AccountCard key={a.id} account={a} provider={provider} focused={a.id === focusId} onMove={(d) => move(peers, i, d)} />;
              })}
            </div>
          </section>
        );
      })}
      {groups.length === 0 && <div className="muted small">No accounts yet.</div>}
      <h2>Add account</h2>
      <AddAccount />
    </div>
  );
}

function loginChip(a: AccountView) {
  const s = a.login;
  const cls = s.status === 'logged_in' ? 'ok' : s.status === 'unknown' ? '' : 'danger';
  const text = s.status === 'logged_in' ? 'ready' : s.status === 'logged_out' ? 'needs credentials' : s.status;
  return (
    <span className={`chip ${cls}`} title={s.detail}>
      {text}
      {s.detail && s.status === 'logged_in' ? ` · ${s.detail}` : ''}
    </span>
  );
}

function AccountCard({ account: a, provider, focused, onMove }: { account: AccountView; provider: ProviderInfo; focused: boolean; onMove(dir: -1 | 1): void }) {
  const { showError, notify, loadAccounts, loadModels } = useData('showError', 'notify', 'loadAccounts', 'loadModels');
  const [key, setKey] = useState('');
  const [budget, setBudget] = useState(a.budgetUsd?.toString() ?? '');
  const run = (p: Promise<unknown>) => p.then(loadAccounts).catch(showError);
  const inCooldown = a.cooldownUntil && a.cooldownUntil > Date.now();
  const cliName = a.family === 'anthropic' ? 'claude CLI' : 'codex CLI';

  return (
    <div className="card" style={focused ? { borderColor: 'var(--accent)' } : undefined}>
      <div className="row wrap">
        <EditableText
          className="strong"
          label="Account name"
          value={a.label}
          onSave={(label) => run(api.invoke('accounts:update', { id: a.id, patch: { label } }))}
        />
        <span className="chip">{a.kind === 'cli' ? `subscription · ${cliName}` : 'API key'}</span>
        {loginChip(a)}
        {!a.enabled && <span className="chip warn">disabled</span>}
        {inCooldown && (
          <span className="chip warn" title={a.cooldownReason ?? undefined}>
            cooldown {formatRelative(a.cooldownUntil!)}
          </span>
        )}
        <span className="spacer" />
        <button onClick={() => onMove(-1)} title="Earlier in failover order">
          ↑
        </button>
        <button onClick={() => onMove(1)} title="Later in failover order">
          ↓
        </button>
      </div>
      {a.kind === 'cli' && (
        <div className="muted small" style={{ marginTop: 6 }}>
          Config dir: <code>{a.config.configDir ?? `${a.family === 'anthropic' ? '~/.claude' : '~/.codex'} (CLI default)`}</code>
        </div>
      )}
      {(a.kind === 'cli' || a.usageSync?.orgSpendUsd != null || a.hasAdminKey) && (
        <div style={{ marginTop: 8 }}>
          <LimitBars account={a} />
        </div>
      )}
      {a.kind === 'api' && (a.config.baseUrl || provider.baseUrl) && (
        <div className="muted small" style={{ marginTop: 6 }}>
          Endpoint: <code>{a.config.baseUrl || provider.baseUrl}</code>
        </div>
      )}
      <div className="row wrap" style={{ marginTop: 10 }}>
        {a.kind === 'cli' ? (
          <button onClick={() => run(api.invoke('accounts:login', { id: a.id }))}>Log in (Terminal)</button>
        ) : (
          <>
            <input
              type="password"
              placeholder={a.hasSecret ? 'Replace API key…' : provider.builtin ? 'Paste API key' : 'API key (optional)'}
              value={key}
              onChange={(e) => setKey(e.target.value)}
            />
            <button
              disabled={!key.trim()}
              onClick={() => {
                run(api.invoke('accounts:setSecret', { id: a.id, apiKey: key.trim() }));
                setKey('');
              }}
            >
              Save key
            </button>
          </>
        )}
        <button onClick={() => run(api.invoke('accounts:refreshLogin', { id: a.id }))}>Check</button>
        {a.kind === 'api' && (
          <button
            onClick={() =>
              api
                .invoke('models:refresh', { accountId: a.id })
                .then((r) => {
                  void loadModels();
                  notify(`${r.added} new model(s) from ${provider.label}`);
                })
                .catch(showError)
            }
          >
            Refresh models
          </button>
        )}
        {a.kind === 'api' && provider.builtin && !a.config.baseUrl && !provider.baseUrl && <AdminKeyField account={a} />}
        <span className="spacer" />
        <label className="row small">
          <input type="checkbox" checked={a.enabled} onChange={(e) => run(api.invoke('accounts:update', { id: a.id, patch: { enabled: e.target.checked } }))} />
          Enabled
        </label>
      </div>
      <div className="row wrap" style={{ marginTop: 10 }}>
        <span className="small muted">Budget</span>
        <input
          className="price"
          placeholder="none"
          value={budget}
          onChange={(e) => setBudget(e.target.value)}
          onBlur={() => {
            const v = budget.trim() === '' ? null : Number(budget);
            if (v !== null && !(v > 0)) return showError(new Error('Budget must be a positive number'));
            if (v !== a.budgetUsd) run(api.invoke('accounts:update', { id: a.id, patch: { budgetUsd: v } }));
          }}
        />
        <select
          value={a.budgetPeriod}
          onChange={(e) => run(api.invoke('accounts:update', { id: a.id, patch: { budgetPeriod: e.target.value as BudgetPeriod } }))}
        >
          <option value="day">per day</option>
          <option value="week">per week</option>
          <option value="month">per month</option>
        </select>
        <span className="small muted">
          spent {formatUsd(a.periodSpendUsd)} this {a.budgetPeriod}
          {a.kind === 'cli' ? ' (API-equivalent)' : ''}
        </span>
        <span className="spacer" />
        {inCooldown ? (
          <button onClick={() => run(api.invoke('accounts:setCooldown', { id: a.id, minutes: null }))}>Clear cooldown</button>
        ) : (
          <button onClick={() => run(api.invoke('accounts:setCooldown', { id: a.id, minutes: 15 }))} title="Simulate a usage limit">
            Force cooldown 15m
          </button>
        )}
        <button
          className="danger"
          onClick={() => {
            const login =
              a.kind === 'cli' && a.config.configDir !== null ? ' If its login is an isolated one that Brian made, that login is signed out and deleted.' : '';
            if (confirm(`Remove ${a.label}? Usage history is kept without the account link.${login}`)) run(api.invoke('accounts:delete', { id: a.id }));
          }}
        >
          Remove
        </button>
      </div>
    </div>
  );
}

export function AddAccount() {
  const { providers, showError, loadAccounts } = useData('providers', 'showError', 'loadAccounts');
  const [providerId, setProviderId] = useState('anthropic');
  const provider = providers.find((p) => p.id === providerId) ?? providers[0];
  const [kindChoice, setKind] = useState<AccountKind>('cli');
  const kind: AccountKind = provider?.builtin ? kindChoice : 'api';
  const [label, setLabel] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [dirMode, setDirMode] = useState<'isolated' | 'default' | 'custom'>('isolated');
  const [customDir, setCustomDir] = useState('');
  if (!provider) return null;
  const isAnthropic = provider.family === 'anthropic';

  const create = async () => {
    try {
      await api.invoke('accounts:create', {
        provider: provider.id,
        kind,
        label: label.trim() || `${provider.label} ${kind === 'cli' ? 'subscription' : 'API'}`,
        ...(kind === 'api' && apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
        ...(kind === 'cli' && dirMode === 'default' ? { configDir: null } : {}),
        ...(kind === 'cli' && dirMode === 'custom' ? { configDir: customDir.trim() } : {}),
      });
      setLabel('');
      setApiKey('');
      await loadAccounts();
    } catch (e) {
      showError(e);
    }
  };

  return (
    <div className="card stack">
      <div className="row wrap">
        <select value={provider.id} onChange={(e) => setProviderId(e.target.value)}>
          {providers.map((p) => (
            <option key={p.id} value={p.id}>
              {p.label}
            </option>
          ))}
        </select>
        {provider.builtin ? (
          <select value={kind} onChange={(e) => setKind(e.target.value as AccountKind)}>
            <option value="cli">Subscription ({isAnthropic ? 'Claude via claude CLI' : 'ChatGPT via codex CLI'})</option>
            <option value="api">API key</option>
          </select>
        ) : (
          <span className="chip">API key · {provider.baseUrl ?? 'no base URL set'}</span>
        )}
        <input placeholder="Label, e.g. Work — personal plan" value={label} onChange={(e) => setLabel(e.target.value)} style={{ flex: 1, minWidth: 160 }} />
      </div>
      {kind === 'api' ? (
        <input
          type="password"
          placeholder={provider.builtin ? 'API key (stored encrypted via the macOS Keychain)' : 'API key — leave empty for keyless local servers'}
          value={apiKey}
          onChange={(e) => setApiKey(e.target.value)}
        />
      ) : (
        <div className="row wrap small">
          <label className="row">
            <input type="radio" checked={dirMode === 'isolated'} onChange={() => setDirMode('isolated')} /> New isolated login (for multiple accounts)
          </label>
          <label className="row">
            <input type="radio" checked={dirMode === 'default'} onChange={() => setDirMode('default')} /> Use the CLI's existing login (
            {isAnthropic ? '~/.claude' : '~/.codex'})
          </label>
          <label className="row">
            <input type="radio" checked={dirMode === 'custom'} onChange={() => setDirMode('custom')} /> Custom dir
          </label>
          {dirMode === 'custom' && <input placeholder="/path/to/config" value={customDir} onChange={(e) => setCustomDir(e.target.value)} />}
        </div>
      )}
      <div className="row">
        <button
          className="primary"
          onClick={() => void create()}
          disabled={(kind === 'api' && provider.builtin && !apiKey.trim()) || (kind === 'cli' && dirMode === 'custom' && !customDir.trim())}
        >
          Add account
        </button>
        {kind === 'cli' && dirMode === 'isolated' && <span className="muted small">Then click “Log in (Terminal)” on the new account.</span>}
      </div>
    </div>
  );
}

/** Optional org admin key: lets Brian read provider-reported spend for this key's organization. */
function AdminKeyField({ account: a }: { account: AccountView }) {
  const { showError, loadAccounts } = useData('showError', 'loadAccounts');
  const [open, setOpen] = useState(false);
  const [key, setKey] = useState('');
  const hint = a.family === 'anthropic' ? 'sk-ant-admin…' : 'sk-admin…';
  if (!open) {
    return (
      <button className="link small" onClick={() => setOpen(true)} title="Shows organization spend from the provider (all keys)">
        {a.hasAdminKey ? 'Admin key set · change' : '+ Admin key for org spend'}
      </button>
    );
  }
  const save = (value: string | null) =>
    api
      .invoke('accounts:setAdminKey', { id: a.id, adminKey: value })
      .then(() => {
        setKey('');
        setOpen(false);
        return loadAccounts();
      })
      .catch(showError);
  return (
    <span className="row small">
      <input type="password" placeholder={`Admin key (${hint})`} value={key} onChange={(e) => setKey(e.target.value)} />
      <button disabled={!key.trim()} onClick={() => void save(key.trim())}>
        Save
      </button>
      {a.hasAdminKey && (
        <button className="danger" onClick={() => void save(null)}>
          Remove
        </button>
      )}
      <button className="link" onClick={() => setOpen(false)}>
        Cancel
      </button>
    </span>
  );
}
