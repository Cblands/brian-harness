import { useState, type ReactNode } from 'react';
import { errorHint } from '@shared/errorHints';
import { api, formatUsd } from '../../../api';
import { useData } from '../../../stores/data';
import { AddAccount } from '../../Accounts';
import { AddProvider } from '../../settings/ProvidersPanel';
import { CopyCommand } from '../../settings/ToolsCard';
import { TestResult, errText, useCopy, useDetect } from '../shared';

export function ModelStep() {
  const { accounts, providers, showError, loadAccounts } = useData('accounts', 'providers', 'showError', 'loadAccounts');
  const { detect, redetect } = useDetect();
  const copy = useCopy();
  const [showProvider, setShowProvider] = useState(false);
  const [testAccount, setTestAccount] = useState('');
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: ReactNode } | null>(null);
  const enabled = accounts.filter((a) => a.enabled);
  const acct = enabled.find((a) => a.id === testAccount) ?? enabled[0];
  const ownLogin = (provider: 'anthropic' | 'openai') => accounts.find((a) => a.provider === provider && a.kind === 'cli' && !a.config.configDir);
  const addCliLogin = (provider: 'anthropic' | 'openai') =>
    api
      .invoke('accounts:create', { provider, kind: 'cli', label: provider === 'anthropic' ? 'Claude (my login)' : 'ChatGPT (my login)', configDir: null })
      .then(loadAccounts)
      .catch(showError);
  const test = async () => {
    if (!acct) return;
    setTesting(true);
    setResult(null);
    try {
      const r = await api.invoke('onboarding:testModel', { accountId: acct.id });
      setResult({ ok: true, text: `“${r.text || '(empty reply)'}” from ${r.model} on ${r.account} · ${formatUsd(r.costUsd)}` });
    } catch (e) {
      const msg = errText(e);
      setResult({
        ok: false,
        text: (
          <>
            {errorHint(msg) ?? 'The test turn failed.'} <span className="muted">({msg.slice(0, 240)})</span>
          </>
        ),
      });
    } finally {
      setTesting(false);
    }
  };
  const cli = (provider: 'anthropic' | 'openai') => {
    const found = provider === 'anthropic' ? detect?.claude : detect?.codex;
    const name = provider === 'anthropic' ? 'Claude Code' : 'Codex';
    const own = ownLogin(provider);
    return (
      <div className="card stack small" data-testid={`ob-cli-${provider}`}>
        <strong>Use my {name} login</strong>
        <span className="muted">
          {found ? (
            <>
              Found <code>{found}</code>. Brian uses the login it already has ({provider === 'anthropic' ? '~/.claude' : '~/.codex'}), so a subscription works
              with no key.
            </>
          ) : (
            <>Not installed on this Mac.</>
          )}
        </span>
        {own ? (
          <span className="chip ok">Added as {own.label}</span>
        ) : (
          <div>
            <button className="primary" disabled={!found} onClick={() => void addCliLogin(provider)}>
              Use my {name} login
            </button>
          </div>
        )}
      </div>
    );
  };
  return (
    <div className="stack">
      <div className="ob-cards">
        {cli('anthropic')}
        {cli('openai')}
      </div>
      <div className="card stack small">
        <strong>Install Claude Code / Codex</strong>
        <span className="muted">Subscriptions (Claude, ChatGPT) run through their CLIs. Install one, then re-detect.</span>
        <span>
          Claude Code: <CopyCommand cmd="brew install --cask claude-code@latest" onCopy={copy} />
        </span>
        <span>
          Codex: <CopyCommand cmd="npm i -g @openai/codex" onCopy={copy} />
        </span>
        <div>
          <button onClick={() => void redetect()}>Re-detect</button>
        </div>
      </div>
      <details className="card">
        <summary>
          <strong>Add an API key</strong> <span className="muted small">Anthropic, OpenAI, or any compatible provider</span>
        </summary>
        <div className="stack" style={{ marginTop: 8 }}>
          <AddAccount />
          <button className="link small" onClick={() => setShowProvider((v) => !v)}>
            {showProvider ? 'Hide' : 'Add a provider (OpenRouter, Groq, Ollama…)'}
          </button>
          {showProvider && <AddProvider stay onAdded={() => void useData.getState().loadProviders()} />}
          <span className="muted small">{providers.length} providers available. Keys are encrypted with the macOS Keychain.</span>
        </div>
      </details>
      <div className="card stack small" data-testid="ob-model-test">
        <strong>Test</strong>
        <span className="muted">
          One short turn (&ldquo;Reply with OK&rdquo;) on the cheapest model for the account; shows the model, the account and the cost.
        </span>
        <div className="row wrap">
          <select aria-label="Account to test" value={acct?.id ?? ''} onChange={(e) => setTestAccount(e.target.value)} disabled={!enabled.length}>
            {!enabled.length && <option value="">Add an account first</option>}
            {enabled.map((a) => (
              <option key={a.id} value={a.id}>
                {a.label}
              </option>
            ))}
          </select>
          <button disabled={!acct || testing} onClick={() => void test()}>
            {testing ? 'Testing…' : 'Test'}
          </button>
        </div>
        <TestResult result={result} />
      </div>
    </div>
  );
}
