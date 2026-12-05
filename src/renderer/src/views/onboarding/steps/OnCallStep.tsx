import { useState, type ReactNode } from 'react';
import type { OnCallSettings } from '@shared/oncall';
import { DEFAULT_ALERT_QUERY, DEFAULT_ROOTLY_QUERY } from '@shared/oncall';
import { api } from '../../../api';
import { useData } from '../../../stores/data';
import { AtlassianFields, SecretRow, TextField } from '../../oncall/shared';
import { TestResult, errText, useOnCall } from '../shared';

export function OnCallStep() {
  const { showError } = useData('showError');
  const { s, save, setSecret } = useOnCall();
  const [choice, setChoice] = useState<OnCallSettings['connection'] | 'skip' | null>(null);
  const [query, setQuery] = useState<string | null>(null);
  const [result, setResult] = useState<{ ok: boolean; text: ReactNode } | null>(null);
  if (!s) return null;
  const picked = choice ?? (s.enabled ? s.connection : null);
  const pick = (c: OnCallSettings['connection'] | 'skip') => {
    setChoice(c);
    setResult(null);
    void (c === 'skip' ? save({ enabled: false }) : save({ connection: c, enabled: true }));
  };
  const placeholder = s.connection === 'rootly' ? DEFAULT_ROOTLY_QUERY : DEFAULT_ALERT_QUERY;
  const test = async () => {
    const q = (query ?? s.query) || placeholder;
    setResult(null);
    try {
      if (q !== s.query) await save({ query: q });
      const r = await api.invoke('oncall:testQuery', { query: q, team: false });
      setResult({ ok: true, text: `${r.count} open alert${r.count === 1 ? '' : 's'} match${r.sample.length ? `: ${r.sample.slice(0, 3).join(' · ')}` : ''}` });
      void api.invoke('onboarding:trackTest', { step: 'oncall', ok: true });
    } catch (e) {
      const msg = errText(e);
      setResult({ ok: false, text: <>The query failed: {msg.slice(0, 300)}</> });
      void api.invoke('onboarding:trackTest', { step: 'oncall', ok: false, detail: msg }).catch(showError);
    }
  };
  const options: { id: OnCallSettings['connection'] | 'skip'; label: string }[] = [
    { id: 'rootly', label: 'Rootly' },
    { id: 'atlassian', label: 'Jira Service Management' },
    { id: 'opsgenie', label: 'OpsGenie' },
    { id: 'skip', label: 'Skip (no on-call)' },
  ];
  return (
    <div className="stack">
      <div className="row wrap" role="radiogroup" aria-label="On-call system">
        {options.map((o) => (
          <label key={o.id} className="row">
            <input type="radio" name="oncall" checked={picked === o.id || (o.id === 'skip' && picked === 'skip')} onChange={() => pick(o.id)} />
            {o.label}
          </label>
        ))}
      </div>
      {picked && picked !== 'skip' && (
        <div className="card stack small">
          {picked === 'rootly' && (
            <SecretRow
              label="Rootly API key"
              hint="Rootly › Account › Manage API Keys (a personal key acts as you)."
              has={s.hasRootlyToken}
              onSave={(v) => setSecret('rootly_token', v)}
            />
          )}
          {picked === 'atlassian' && (
            <>
              <AtlassianFields s={s} save={save} />
              <SecretRow
                label="API token"
                hint="A classic token from id.atlassian.com › Security › API tokens (not “with scopes”)."
                has={s.hasAtlassianToken}
                onSave={(v) => setSecret('atlassian_token', v)}
              />
            </>
          )}
          {picked === 'opsgenie' && (
            <>
              <label className="row">
                Region
                <select value={s.region} onChange={(e) => void save({ region: e.target.value as 'us' | 'eu' })}>
                  <option value="us">US</option>
                  <option value="eu">EU</option>
                </select>
              </label>
              <SecretRow
                label="API key (read)"
                hint="An API integration key with Read access."
                has={s.hasReadKey}
                onSave={(v) => setSecret('opsgenie_read', v)}
              />
              <label className="stack">
                <span>My OpsGenie username (usually your login email)</span>
                <TextField value={s.username} placeholder="you@example.com" onSave={(username) => void save({ username })} />
              </label>
            </>
          )}
          <label className="stack">
            <span>
              Alerts that are mine{' '}
              <span className="muted">
                (<code>{'<me>'}</code> is you)
              </span>
            </span>
            <div className="row">
              <input
                value={query ?? s.query}
                placeholder={placeholder}
                onChange={(e) => setQuery(e.target.value)}
                style={{ flex: 1, fontFamily: 'var(--mono)' }}
              />
              <button disabled={!s.connected} onClick={() => void test()}>
                Test query
              </button>
            </div>
          </label>
          {!s.connected && <span className="muted">Add the credentials above to test.</span>}
          <TestResult result={result} />
          <span className="muted">
            <strong>Act only while I&apos;m on call:</strong> Brian finds your shifts from the schedule (or a switch in On-call). Off call it doesn&apos;t
            investigate, banner or acknowledge, and only checks alerts once a day.
          </span>
        </div>
      )}
    </div>
  );
}
