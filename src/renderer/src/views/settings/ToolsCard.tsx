import { useCallback, useEffect, useState } from 'react';
import type { ToolInfo } from '@shared/types';
import { api } from '../../api';
import { useData } from '../../stores/data';

/** The CLIs Brian runs, with the exact binary, its version, and how to update it. */
export function ToolsCard() {
  const { showError, notify } = useData('showError', 'notify');
  const [tools, setTools] = useState<ToolInfo[] | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => {
    setBusy(true);
    api
      .invoke('tools:versions')
      .then(setTools)
      .catch(showError)
      .finally(() => setBusy(false));
  }, [showError]);
  useEffect(load, [load]);
  const copy = (text: string) =>
    navigator.clipboard
      .writeText(text)
      .then(() => notify(`Copied: ${text}`))
      .catch(showError);
  return (
    <div className="card stack" data-testid="tools-card">
      <div className="row">
        <strong>Command-line tools</strong>
        <span className="spacer" />
        <button disabled={busy} onClick={load}>
          {busy ? 'Checking…' : 'Refresh'}
        </button>
      </div>
      <span className="muted small">
        The exact binaries Brian runs (found through your login shell's PATH, which can differ from a terminal's) and their versions. Brian never updates them
        itself.
      </span>
      {!tools ? (
        <span className="muted small cursor">Checking</span>
      ) : (
        <table className="tools">
          <tbody>
            {tools.map((t) => (
              <tr key={t.id} data-tool={t.id}>
                <td className="nowrap">
                  <strong>{t.label}</strong>
                  <div className="muted small">{t.usedFor}</div>
                </td>
                <td className="nowrap">
                  {t.version ? (
                    <span className={`chip ${t.outdated ? 'danger' : 'ok'}`} title={t.raw ?? undefined}>
                      {t.version}
                    </span>
                  ) : (
                    <span className="chip danger">{t.path ? 'error' : 'not found'}</span>
                  )}
                  {t.channel && <div className="muted small">{t.channel} channel</div>}
                  {t.newer && !t.outdated && (
                    <div className="small" style={{ color: 'var(--warn)' }}>
                      {t.newer} available
                    </div>
                  )}
                </td>
                <td className="small tools-detail">
                  {t.path ? (
                    <code title={t.realPath ? `→ ${t.realPath}` : undefined}>{t.path}</code>
                  ) : (
                    <span>
                      Not installed. <CopyCommand cmd={t.install} onCopy={copy} />
                    </span>
                  )}
                  {t.error && t.path && <div className="error-text">{t.error}</div>}
                  {t.outdated && (
                    <div style={{ color: 'var(--danger)' }}>
                      Too old: a recent run needed {t.requiredAtLeast} or newer. Update with <CopyCommand cmd={t.updateCommand ?? ''} onCopy={copy} />
                    </div>
                  )}
                  {t.note && <div className="muted">{t.note}</div>}
                  {(t.latest || t.stable) && (
                    <div className="muted">
                      Newest published: {t.stable && t.stable !== t.latest ? `stable ${t.stable} · latest ${t.latest ?? '?'}` : t.latest}
                    </div>
                  )}
                  {!t.outdated && t.path && t.updateCommand && (
                    <div className="muted">
                      Update: <CopyCommand cmd={t.updateCommand} onCopy={copy} />
                    </div>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

export function CopyCommand({ cmd, onCopy }: { cmd: string; onCopy(cmd: string): void }) {
  if (!cmd.includes(' ') || cmd.startsWith('Install ') || cmd.includes('://')) return <span>{cmd}</span>;
  return (
    <button className="link" title="Copy to clipboard" onClick={() => onCopy(cmd)}>
      <code>{cmd}</code> ⧉
    </button>
  );
}
