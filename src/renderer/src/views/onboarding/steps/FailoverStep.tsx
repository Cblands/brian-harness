import { api } from '../../../api';
import { useData } from '../../../stores/data';

export function FailoverStep() {
  const { accounts, providers, showError, loadAccounts } = useData('accounts', 'providers', 'showError', 'loadAccounts');
  const addIsolated = (provider: 'anthropic' | 'openai') =>
    api
      .invoke('accounts:create', { provider, kind: 'cli', label: provider === 'anthropic' ? 'Claude (second login)' : 'ChatGPT (second login)' })
      .then(async (a) => {
        await loadAccounts();
        await api.invoke('accounts:login', { id: a.id });
      })
      .catch(showError);
  return (
    <div className="stack">
      <span>Optional. With two accounts on one provider, a turn that hits a usage limit moves to the next one by itself.</span>
      <div className="card stack small">
        {providers
          .filter((p) => accounts.some((a) => a.provider === p.id))
          .map((p) => (
            <span key={p.id}>
              {p.label}:{' '}
              {accounts
                .filter((a) => a.provider === p.id)
                .map((a) => a.label)
                .join(', ')}
            </span>
          ))}
        {!accounts.length && <span className="muted">No accounts yet (Connect a model, the step before).</span>}
      </div>
      <div className="row wrap">
        <button onClick={() => void addIsolated('anthropic')}>Add another Claude login…</button>
        <button onClick={() => void addIsolated('openai')}>Add another ChatGPT login…</button>
      </div>
      <span className="muted small">Each opens Terminal to sign in, isolated from your own CLI login. An API key works too (Settings › Accounts).</span>
    </div>
  );
}
