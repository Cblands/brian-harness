import { useEffect, useState } from 'react';
import type { OnCallStatus } from '@shared/oncall';
import { api } from '../../../api';
import { useData } from '../../../stores/data';
import { AWS_REGIONS, HEALTH_LABEL, NewRelicAccountIdsField, SecretRow, TextField } from '../../oncall/shared';
import { useDetect, useOnCall } from '../shared';

export function LogsStep() {
  const { showError } = useData('showError');
  const { s, save, setSecret } = useOnCall();
  const { detect } = useDetect();
  const [status, setStatus] = useState<OnCallStatus | null>(null);
  const [checking, setChecking] = useState(false);
  useEffect(() => {
    api.invoke('oncall:status').then(setStatus).catch(showError);
  }, [showError]);
  if (!s) return null;
  const profiles = detect?.awsProfiles ?? [];
  const envOf = (profile: string) => s.aws.find((e) => e.profile === profile);
  const toggle = (name: string, region: string | null, on: boolean) =>
    void save({ aws: on ? [...s.aws, { label: name, profile: name, region: region ?? 'us-east-1' }] : s.aws.filter((e) => e.profile !== name) });
  const patchEnv = (profile: string, patch: { label?: string; region?: string }) =>
    void save({ aws: s.aws.map((e) => (e.profile === profile ? { ...e, ...patch } : e)) });
  const check = async () => {
    setChecking(true);
    try {
      const st = await api.invoke('oncall:checkSources');
      setStatus(st);
      const bad = [
        ...st.aws.filter((e) => e.health !== 'ok').map((e) => `${e.label}: ${e.detail ?? e.health}`),
        ...(s.newRelic.hasKey && st.newRelic.health !== 'ok' ? [`New Relic: ${st.newRelic.detail ?? st.newRelic.health}`] : []),
      ];
      void api.invoke('onboarding:trackTest', { step: 'logs', ok: !bad.length, ...(bad.length ? { detail: bad.join('; ') } : {}) });
    } catch (e) {
      showError(e);
    } finally {
      setChecking(false);
    }
  };
  const health = (label: string) => status?.aws.find((e) => e.label === label);
  return (
    <div className="stack">
      <div className="card stack small" data-testid="ob-aws">
        <strong>AWS (CloudWatch)</strong>
        <span className="muted">
          Profiles from your <code>~/.aws/config</code>. Tick the environments investigations may read; Brian only reads logs and metrics.
        </span>
        {!profiles.length && <span className="muted">No profiles found{detect?.aws ? '' : ' (and the AWS CLI is not installed)'}.</span>}
        {profiles.map((p) => {
          const env = envOf(p.name);
          const h = env ? health(env.label) : undefined;
          return (
            <div key={p.name} className="row wrap">
              <label className="row" style={{ minWidth: 180 }}>
                <input type="checkbox" aria-label={`Use AWS profile ${p.name}`} checked={!!env} onChange={(e) => toggle(p.name, p.region, e.target.checked)} />
                <code>{p.name}</code>
              </label>
              {env && (
                <>
                  <TextField value={env.label} placeholder="label, e.g. prod" onSave={(label) => label.trim() && patchEnv(p.name, { label: label.trim() })} />
                  <select aria-label={`Region for ${p.name}`} value={env.region} onChange={(e) => patchEnv(p.name, { region: e.target.value })}>
                    {[...new Set([env.region, ...AWS_REGIONS])].map((r) => (
                      <option key={r} value={r}>
                        {r}
                      </option>
                    ))}
                  </select>
                  {h && (
                    <span className={`chip${h.health === 'ok' ? ' ok' : ' warn'}`}>
                      {h.detail === 'not checked yet' ? 'not checked' : HEALTH_LABEL[h.health]}
                    </span>
                  )}
                  {h?.health === 'needs_login' && (
                    <button onClick={() => api.invoke('oncall:awsLogin', { profile: p.name }).catch(showError)}>aws sso login</button>
                  )}
                </>
              )}
            </div>
          );
        })}
      </div>
      <div className="card stack small">
        <strong>New Relic (optional)</strong>
        <SecretRow
          label="User API key"
          hint="A User key (NRAK-…); Brian only runs read queries."
          has={s.newRelic.hasKey}
          onSave={(v) => setSecret('newrelic', v)}
        />
        <label className="row">
          Account ids
          <NewRelicAccountIdsField s={s} save={save} />
        </label>
      </div>
      <div className="row">
        <button disabled={checking || (!s.aws.length && !s.newRelic.hasKey)} onClick={() => void check()}>
          {checking ? 'Testing…' : 'Test'}
        </button>
        {status && (s.aws.length > 0 || s.newRelic.hasKey) && (
          <span className="small muted" data-testid="ob-test-result">
            {[
              ...status.aws.map((e) => `${e.label}: ${HEALTH_LABEL[e.health]}`),
              ...(s.newRelic.hasKey ? [`New Relic: ${HEALTH_LABEL[status.newRelic.health]}`] : []),
            ].join(' · ')}
          </span>
        )}
      </div>
    </div>
  );
}
