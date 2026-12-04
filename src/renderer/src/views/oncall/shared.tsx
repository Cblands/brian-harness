import { useEffect, useState } from 'react';
import type { SourceHealth } from '@shared/oncall';

// On-call connection pieces shared by Settings › On-call.

export const HEALTH_LABEL: Record<SourceHealth, string> = { ok: 'ok', needs_login: 'needs login', error: 'error', not_configured: 'not set up' };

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
