import { useEffect, useState } from 'react';
import type { InvokeRequest } from '@shared/ipc';
import type { OnCallSettings, SourceHealth } from '@shared/oncall';

// On-call connection pieces shared by Settings › On-call and the onboarding wizard.

export const HEALTH_LABEL: Record<SourceHealth, string> = { ok: 'ok', needs_login: 'needs login', error: 'error', not_configured: 'not set up' };

export type OnCallPatch = NonNullable<InvokeRequest<'oncall:setSettings'>>;

export const AWS_REGIONS = [
  'us-east-1',
  'us-east-2',
  'us-west-1',
  'us-west-2',
  'ca-central-1',
  'eu-west-1',
  'eu-west-2',
  'eu-central-1',
  'eu-north-1',
  'ap-southeast-1',
  'ap-southeast-2',
  'ap-northeast-1',
  'ap-south-1',
  'sa-east-1',
];

/** "1234567, 7654321" (commas or spaces) → the positive integers in it. */
export const parseNewRelicAccountIds = (v: string): number[] =>
  v
    .split(/[\s,]+/)
    .filter(Boolean)
    .map(Number)
    .filter((n) => Number.isInteger(n) && n > 0);

export function SecretRow({ label, hint, has, onSave }: { label: string; hint: string; has: boolean; onSave(v: string | null): Promise<unknown> }) {
  const [v, setV] = useState('');
  return (
    <div className="stack small">
      <div className="row wrap">
        <span style={{ minWidth: 160 }}>{label}</span>
        <span className={`chip${has ? '' : ' warn'}`}>{has ? 'saved' : 'not set'}</span>
        <input
          type="password"
          aria-label={label}
          value={v}
          placeholder={has ? 'Replace…' : 'Paste the key'}
          onChange={(e) => setV(e.target.value)}
          style={{ flex: 1, minWidth: 200 }}
        />
        <button disabled={!v.trim()} onClick={() => void onSave(v.trim()).then(() => setV(''))}>
          Save
        </button>
        {has && (
          <button className="link" onClick={() => confirm(`Forget the ${label}?`) && void onSave(null)}>
            Forget
          </button>
        )}
      </div>
      <span className="muted">{hint}</span>
    </div>
  );
}

export function TextField({ value, placeholder, onSave, mono }: { value: string; placeholder?: string; onSave(v: string): void; mono?: boolean }) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  return (
    <input
      value={v}
      placeholder={placeholder}
      onChange={(e) => setV(e.target.value)}
      onBlur={() => v !== value && onSave(v)}
      onKeyDown={(e) => e.key === 'Enter' && v !== value && onSave(v)}
      style={mono ? { fontFamily: 'var(--mono)' } : undefined}
    />
  );
}

/** The Atlassian (Jira Service Management) connection's site and email fields. */
export function AtlassianFields({ s, save }: { s: OnCallSettings; save(p: OnCallPatch): Promise<void> }) {
  return (
    <>
      <label className="stack">
        <span>Atlassian site</span>
        <TextField value={s.atlassianSite} placeholder="your-company.atlassian.net" onSave={(atlassianSite) => void save({ atlassianSite })} />
      </label>
      <label className="stack">
        <span>Your Atlassian email</span>
        <TextField value={s.username} placeholder="you@example.com" onSave={(username) => void save({ username })} />
      </label>
    </>
  );
}

/** New Relic account ids as one comma-separated text field. */
export function NewRelicAccountIdsField({ s, save }: { s: OnCallSettings; save(p: OnCallPatch): Promise<void> }) {
  return (
    <TextField
      value={s.newRelic.accountIds.join(', ')}
      placeholder="1234567, 7654321"
      onSave={(v) => void save({ newRelic: { ...s.newRelic, accountIds: parseNewRelicAccountIds(v) } })}
    />
  );
}
