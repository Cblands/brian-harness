import { useCallback, useEffect, useState } from 'react';
import type { Pipeline, RepoInfo } from '@shared/pipelines';
import { api } from '../api';
import { useData } from '../stores/data';
import { HowTo } from '../components/HowTo';

/** Settings › Repos: repositories Brian works in, their commands and pipeline. */
export function ReposPanel() {
  const { showError, notify } = useData();
  const [repos, setRepos] = useState<RepoInfo[] | null>(null);
  const [pipelines, setPipelines] = useState<Pipeline[]>([]);
  const [slug, setSlug] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const load = useCallback(() => {
    api.invoke('repos:list').then(setRepos).catch(showError);
    api.invoke('pipelines:list').then(setPipelines).catch(showError);
  }, [showError]);
  useEffect(load, [load]);
  const run = (key: string, p: Promise<unknown>, done?: string) => {
    setBusy(key);
    p.then(() => {
      if (done) notify(done);
      load();
    })
      .catch(showError)
      .finally(() => setBusy(null));
  };
  const valid = /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(slug.trim());
  const def = pipelines.find((p) => p.isDefault);

  return (
    <div className="stack" data-testid="repos-panel">
      <HowTo id="repos" title="How repos are used">
        <p>
          The repositories Brian checks out code from: PR pipelines, conflict resolution and agent reviews all work in a throwaway <b>worktree</b> under Brian’s
          data folder, so your own working tree is never touched.
        </p>
        <ul>
          <li>
            <b>Local checkout</b>: point Brian at your existing clone to reuse its objects (faster, no second download). Brian looks in the usual places when
            you add a repo; <b>Choose…</b> picks one by hand. Without one, Brian makes its own partial clone the first time it needs the code.
          </li>
          <li>
            <b>Test command</b> (e.g. <code>npm test</code>): validators may run it to settle a finding, and a pipeline fix is committed only when it passes.{' '}
            <b>Lint</b> runs after a fix (its result goes in the report). <b>Setup</b> (e.g. <code>npm ci</code>) runs in a fresh worktree before the fix agent
            starts.
          </li>
          <li>
            <b>Pipeline</b>: which pipeline Start uses on this repo’s PRs (Settings › Pipelines). Commands run on your Mac with your login shell’s PATH; only
            add commands you would run yourself.
          </li>
        </ul>
      </HowTo>
      <div className="row">
        <input aria-label="Repository" placeholder="owner/repo" value={slug} onChange={(e) => setSlug(e.target.value)} style={{ width: 260 }} />
        <button
          disabled={!valid || busy === 'add'}
          onClick={() =>
            run(
              'add',
              api.invoke('repos:add', { slug: slug.trim() }).then((r) => {
                setSlug('');
                notify(r.localPath ? `Added ${r.slug}; found your clone at ${r.localPath}` : `Added ${r.slug}`);
              }),
            )
          }
        >
          Add repo
        </button>
      </div>
      {repos?.length === 0 && <span className="muted small">No repos yet. Add one by its GitHub name, e.g. acme/web.</span>}
      {(repos ?? []).map((r) => (
        <div key={r.id} className="card stack small" data-repo={r.slug} style={{ gap: 6 }}>
          <div className="row">
            <strong>{r.slug}</strong>
            {r.defaultBranch && <span className="chip">{r.defaultBranch}</span>}
            <span className="spacer" />
            <button
              className="link"
              onClick={() =>
                confirm(`Remove ${r.slug} from Brian? Its clone and your checkout stay on disk.`) &&
                run(`del-${r.id}`, api.invoke('repos:delete', { id: r.id }))
              }
            >
              Remove
            </button>
          </div>
          <div className="row wrap">
            <span>Code from:</span>
            {r.localPath ? (
              <code style={{ overflowWrap: 'anywhere' }}>{r.localPath}</code>
            ) : (
              <span className="muted">Brian’s own clone{r.cloned ? '' : ' (made on first use)'}</span>
            )}
            <span className="spacer" />
            <button disabled={busy !== null} onClick={() => run(`pick-${r.id}`, api.invoke('repos:pickCheckout', { id: r.id }))}>
              Choose…
            </button>
            <button disabled={busy !== null} onClick={() => run(`detect-${r.id}`, api.invoke('repos:detect', { id: r.id }), 'Found your clone')}>
              Find my clone
            </button>
            {r.localPath ? (
              <button disabled={busy !== null} onClick={() => run(`own-${r.id}`, api.invoke('repos:update', { id: r.id, patch: { localPath: null } }))}>
                Use Brian’s clone
              </button>
            ) : (
              !r.cloned && (
                <button disabled={busy !== null} onClick={() => run(`clone-${r.id}`, api.invoke('repos:clone', { id: r.id }), `Cloned ${r.slug}`)}>
                  {busy === `clone-${r.id}` ? 'Cloning…' : 'Clone now'}
                </button>
              )
            )}
          </div>
          <div className="row wrap">
            <CommandField
              label="Test"
              placeholder="e.g. npm test"
              value={r.testCommand}
              onSave={(v) => run(`t-${r.id}`, api.invoke('repos:update', { id: r.id, patch: { testCommand: v } }), 'Saved')}
            />
            <CommandField
              label="Lint"
              placeholder="optional"
              value={r.lintCommand}
              onSave={(v) => run(`l-${r.id}`, api.invoke('repos:update', { id: r.id, patch: { lintCommand: v } }), 'Saved')}
            />
            <CommandField
              label="Setup"
              placeholder="e.g. npm ci"
              value={r.setupCommand}
              onSave={(v) => run(`s-${r.id}`, api.invoke('repos:update', { id: r.id, patch: { setupCommand: v } }), 'Saved')}
            />
          </div>
          <label className="row">
            Pipeline
            <select
              aria-label={`Pipeline for ${r.slug}`}
              value={r.pipelineId ?? ''}
              onChange={(e) => run(`p-${r.id}`, api.invoke('repos:update', { id: r.id, patch: { pipelineId: e.target.value || null } }))}
            >
              <option value="">Default{def ? ` (${def.name})` : ''}</option>
              {pipelines
                .filter((p) => !p.isDefault)
                .map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
            </select>
          </label>
        </div>
      ))}
    </div>
  );
}

/** A command input that saves on blur or Enter (empty clears it). */
function CommandField({ label, placeholder, value, onSave }: { label: string; placeholder: string; value: string | null; onSave(v: string | null): void }) {
  const [v, setV] = useState(value ?? '');
  useEffect(() => setV(value ?? ''), [value]);
  const save = () => {
    if ((value ?? '') !== v.trim()) onSave(v.trim() || null);
  };
  return (
    <label className="row">
      {label}
      <input
        aria-label={`${label} command`}
        placeholder={placeholder}
        value={v}
        style={{ width: 200, fontFamily: 'var(--mono, monospace)' }}
        onChange={(e) => setV(e.target.value)}
        onBlur={save}
        onKeyDown={(e) => e.key === 'Enter' && save()}
      />
    </label>
  );
}
