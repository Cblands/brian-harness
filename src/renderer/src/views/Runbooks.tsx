import { useCallback, useEffect, useState } from 'react';
import { ALERT_PRIORITIES, type AwsEnv } from '@shared/oncall';
import { describeMatch, regexError, type Runbook, type RunbookInput } from '@shared/runbooks';
import { api } from '../api';
import { useData } from '../stores/data';

const NEW_BODY = [
  '# {{alert.message}}',
  '',
  '## Known causes',
  '- …',
  '',
  '## What to check',
  '1. Errors in the service log group around the alert time in {{env}} (cw_filter_logs or cw_insights_query).',
  '2. …',
  '',
  '## Dashboards',
  '- …',
  '',
  '## Safe first actions',
  '- …',
  '',
  '## Escalate to',
  '- …',
].join('\n');

const blank = (): RunbookInput => ({ name: '', match: {}, body: NEW_BODY, logEnv: null, enabled: true, reinvestigateOnUpdate: false, autoClose: false });
type TestRow = { alertId: string; title: string; runbookId: string | null; runbookName: string; status: 'open' | 'closed' };

/** Settings › On-call › Runbooks. */
export function RunbooksCard({ envs }: { envs: AwsEnv[] }) {
  const { showError, notify } = useData('showError', 'notify');
  const [list, setList] = useState<Runbook[] | null>(null);
  const [editing, setEditing] = useState<{ id: string | null; input: RunbookInput; isDefault: boolean } | null>(null);
  const [test, setTest] = useState<TestRow[] | null>(null);
  const load = useCallback(() => api.invoke('runbooks:list').then(setList).catch(showError), [showError]);
  useEffect(() => {
    void load();
  }, [load]);
  if (!list) return null;
  const open = (r: Runbook | null) => {
    setTest(null);
    setEditing(
      r
        ? {
            id: r.id,
            isDefault: r.isDefault,
            input: {
              name: r.name,
              match: r.match,
              body: r.body,
              logEnv: r.logEnv,
              enabled: r.enabled,
              reinvestigateOnUpdate: r.reinvestigateOnUpdate,
              autoClose: r.autoClose,
              repos: r.repos,
            },
          }
        : { id: null, isDefault: false, input: blank() },
    );
  };
  const save = async () => {
    if (!editing) return;
    try {
      if (editing.id) await api.invoke('runbooks:update', { id: editing.id, patch: editing.input });
      else {
        const r = await api.invoke('runbooks:create', editing.input);
        setEditing({ ...editing, id: r.id });
      }
      notify('Runbook saved');
      await load();
    } catch (e) {
      showError(e);
    }
  };
  const runTest = () =>
    api
      .invoke('runbooks:test', editing ? { draft: { id: editing.id, input: editing.input } } : undefined)
      .then(setTest)
      .catch(showError);

  return (
    <div className="card stack" data-testid="oncall-runbooks">
      <div className="row">
        <strong>Runbooks</strong>
        <span className="spacer" />
        <button
          onClick={() =>
            api
              .invoke('runbooks:import')
              .then((r) => {
                if (r.imported || r.updatedDefault)
                  notify(`Imported ${r.imported} runbook${r.imported === 1 ? '' : 's'}${r.updatedDefault ? ' and updated the Default' : ''}`);
                if (r.errors.length) showError(new Error(r.errors.join('\n')));
                return load();
              })
              .catch(showError)
          }
        >
          Import…
        </button>
        <button
          onClick={() =>
            api
              .invoke('runbooks:export')
              .then((r) => r && notify(`Exported ${r.files.length} files to ${r.dir}`))
              .catch(showError)
          }
        >
          Export…
        </button>
        <button className="primary" onClick={() => open(null)}>
          New runbook
        </button>
      </div>
      <span className="muted small">
        The investigation follows the first enabled runbook (top to bottom) whose rules all match the alert; <strong>Default</strong> catches the rest. Files
        are Markdown with YAML front matter, so runbooks can live in a team repo.
      </span>
      <table className="small" data-testid="runbook-list">
        <tbody>
          {list.map((r, i) => (
            <tr key={r.id} className={editing?.id === r.id ? 'highlight' : ''}>
              <td style={{ width: 54 }}>
                {!r.isDefault && (
                  <>
                    <button
                      className="link"
                      disabled={i === 0}
                      aria-label={`Move ${r.name} up`}
                      onClick={() => api.invoke('runbooks:move', { id: r.id, dir: -1 }).then(setList).catch(showError)}
                    >
                      ↑
                    </button>
                    <button
                      className="link"
                      disabled={i >= list.length - 2}
                      aria-label={`Move ${r.name} down`}
                      onClick={() => api.invoke('runbooks:move', { id: r.id, dir: 1 }).then(setList).catch(showError)}
                    >
                      ↓
                    </button>
                  </>
                )}
              </td>
              <td>
                <button className="link" onClick={() => open(r)}>
                  {r.name}
                </button>
                {!r.enabled && <span className="chip warn">off</span>}
                {r.isDefault && <span className="chip">built in</span>}
              </td>
              <td className="muted">{r.isDefault ? 'everything else' : describeMatch(r.match)}</td>
              <td className="muted">
                {[r.logEnv ? `env ${r.logEnv}` : '', r.reinvestigateOnUpdate ? 're-runs on update' : '', r.autoClose ? 'may propose close' : '']
                  .filter(Boolean)
                  .join(' · ')}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {!editing && (
        <div className="row">
          <button onClick={() => void runTest()}>Test against recent alerts</button>
        </div>
      )}
      {editing && (
        <Editor
          editing={editing}
          setEditing={setEditing}
          envs={envs}
          onSave={save}
          onTest={runTest}
          onClose={() => setEditing(null)}
          onDeleted={() => (setEditing(null), void load())}
        />
      )}
      {test && (
        <div className="stack small" data-testid="runbook-test">
          <strong>Recent alerts would use</strong>
          {test.length === 0 ? (
            <span className="muted">No alerts yet.</span>
          ) : (
            <table>
              <tbody>
                {test.map((t) => (
                  <tr key={t.alertId}>
                    <td className={t.status === 'closed' ? 'muted' : ''}>{t.title}</td>
                    <td>
                      <span className={`chip${editing && (t.runbookId === editing.id || (!editing.id && t.runbookId === '(draft)')) ? ' accent' : ''}`}>
                        {t.runbookName}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}
    </div>
  );
}

function Editor({
  editing,
  setEditing,
  envs,
  onSave,
  onTest,
  onClose,
  onDeleted,
}: {
  editing: { id: string | null; input: RunbookInput; isDefault: boolean };
  setEditing(e: { id: string | null; input: RunbookInput; isDefault: boolean }): void;
  envs: AwsEnv[];
  onSave(): Promise<void>;
  onTest(): void;
  onClose(): void;
  onDeleted(): void;
}) {
  const { showError } = useData('showError');
  const f = editing.input;
  const set = (p: Partial<RunbookInput>) => setEditing({ ...editing, input: { ...f, ...p } });
  const setMatch = (p: Partial<RunbookInput['match']>) => {
    const m = { ...f.match, ...p };
    for (const k of Object.keys(m) as (keyof typeof m)[]) if (m[k] === '' || (Array.isArray(m[k]) && !(m[k] as unknown[]).length)) delete m[k];
    set({ match: m });
  };
  const reErr = regexError(f.match.message);
  return (
    <div className="stack" style={{ borderTop: '1px solid var(--border)', paddingTop: 12 }} data-testid="runbook-editor">
      <div className="row wrap small">
        <input aria-label="Runbook name" placeholder="Name" value={f.name} onChange={(e) => set({ name: e.target.value })} style={{ flex: 1 }} />
        {!editing.isDefault && (
          <label className="row">
            <input type="checkbox" checked={f.enabled} onChange={(e) => set({ enabled: e.target.checked })} />
            Enabled
          </label>
        )}
      </div>
      {editing.isDefault ? (
        <span className="muted small">The Default matches every alert no other runbook matches.</span>
      ) : (
        <div className="stack small">
          <strong>Match (all set rules must hold)</strong>
          <div className="row wrap">
            <label className="row" style={{ flex: 2 }}>
              Message regex
              <input
                aria-label="Message regex"
                value={f.match.message ?? ''}
                placeholder="e.g. cpu|memory"
                onChange={(e) => setMatch({ message: e.target.value })}
                style={{ flex: 1, fontFamily: 'var(--mono)' }}
              />
            </label>
            <label className="row" style={{ flex: 1 }}>
              Alias starts with
              <input
                aria-label="Alias prefix"
                value={f.match.aliasPrefix ?? ''}
                onChange={(e) => setMatch({ aliasPrefix: e.target.value })}
                style={{ flex: 1 }}
              />
            </label>
          </div>
          {reErr && <span className="error-text">Not a valid regular expression: {reErr}</span>}
          <div className="row wrap">
            <label className="row" style={{ flex: 1 }}>
              Tags (any of)
              <input
                aria-label="Tags any of"
                value={(f.match.tagsAny ?? []).join(', ')}
                placeholder="db, orders"
                onChange={(e) =>
                  setMatch({
                    tagsAny: e.target.value
                      .split(',')
                      .map((x) => x.trim())
                      .filter(Boolean),
                  })
                }
                style={{ flex: 1 }}
              />
            </label>
            <label className="row" style={{ flex: 1 }}>
              Source
              <input
                aria-label="Source"
                value={f.match.source ?? ''}
                placeholder="e.g. Datadog or cloudwatch-*"
                onChange={(e) => setMatch({ source: e.target.value })}
                style={{ flex: 1 }}
              />
            </label>
          </div>
          <div className="row wrap">
            Priority
            {ALERT_PRIORITIES.map((p) => (
              <label key={p} className="row">
                <input
                  type="checkbox"
                  checked={f.match.priorities?.includes(p) ?? false}
                  onChange={(e) =>
                    setMatch({ priorities: e.target.checked ? [...(f.match.priorities ?? []), p].sort() : (f.match.priorities ?? []).filter((x) => x !== p) })
                  }
                />
                {p}
              </label>
            ))}
            <span className="muted">(none ticked = any)</span>
          </div>
        </div>
      )}
      <div className="row wrap small">
        <label className="row">
          Logs in
          <select aria-label="Log environment" value={f.logEnv ?? ''} onChange={(e) => set({ logEnv: e.target.value || null })}>
            <option value="">(no AWS environment)</option>
            {[...new Set([...envs.map((e) => e.label), ...(f.logEnv ? [f.logEnv] : [])])].map((l) => (
              <option key={l} value={l}>
                {l}
              </option>
            ))}
          </select>
        </label>
        <label className="row" title="Where fixes for this alert are planned (owner/name, from Settings › Repos); empty = every configured repo">
          Repos
          <input
            aria-label="Runbook repos"
            placeholder="owner/repo, …"
            value={(f.repos ?? []).join(', ')}
            onChange={(e) =>
              set({
                repos: e.target.value
                  .split(',')
                  .map((x) => x.trim())
                  .filter(Boolean),
              })
            }
            style={{ width: 220 }}
          />
        </label>
        <label className="row">
          <input type="checkbox" checked={f.reinvestigateOnUpdate} onChange={(e) => set({ reinvestigateOnUpdate: e.target.checked })} />
          Re-investigate when the alert changes
        </label>
        <label className="row" title="Only when the investigation says noise; opsgenie.close autonomy still decides">
          <input type="checkbox" checked={f.autoClose} onChange={(e) => set({ autoClose: e.target.checked })} />
          Allow proposing to close noise
        </label>
      </div>
      <textarea aria-label="Runbook body" rows={16} value={f.body} onChange={(e) => set({ body: e.target.value })} style={{ fontFamily: 'var(--mono)' }} />
      <span className="muted small">
        Variables: <code>{'{{alert.message}}'}</code> <code>{'{{alert.alias}}'}</code> <code>{'{{alert.priority}}'}</code> <code>{'{{alert.source}}'}</code>{' '}
        <code>{'{{alert.details.<key>}}'}</code> <code>{'{{env}}'}</code>. Name the log groups, NRQL, dashboards and people to page; the agent follows it and
        says what it could not check.
      </span>
      <div className="row">
        <button className="primary" disabled={!f.name.trim() || !!reErr} onClick={() => void onSave()}>
          Save
        </button>
        <button onClick={onTest}>Test against recent alerts</button>
        <button className="link" onClick={onClose}>
          Close
        </button>
        <span className="spacer" />
        {editing.id && !editing.isDefault && (
          <button
            className="danger"
            onClick={() => confirm(`Delete runbook "${f.name}"?`) && void api.invoke('runbooks:delete', { id: editing.id! }).then(onDeleted).catch(showError)}
          >
            Delete
          </button>
        )}
      </div>
    </div>
  );
}
