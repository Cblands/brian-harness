import { useCallback, useEffect, useState } from 'react';
import type { Pipeline, RepoDiscoveryInfo, RepoInfo } from '@shared/pipelines';
import type { InvokeResponse } from '@shared/ipc';
import { api, formatRelative } from '../api';
import { levelOf, useData } from '../stores/data';
import { HowTo } from '../components/HowTo';
import { IssueWorkCard } from './settings/IssueWorkCard';

/** Settings › Repos: repositories Brian works in, their commands and pipeline. */
export function ReposPanel() {
  const { showError, notify, taskTypes } = useData('showError', 'notify', 'taskTypes');
  const codeRunOff = levelOf(taskTypes, 'code.run') === 'observe';
  const [repos, setRepos] = useState<RepoInfo[] | null>(null);
  const [pipelines, setPipelines] = useState<Pipeline[]>([]);
  const [slug, setSlug] = useState('');
  const [filter, setFilter] = useState('');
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
            <b>Pipeline</b>: which pipeline Start uses on this repo’s PRs (Settings › Pipelines).
          </li>
          <li>
            Commands run on your Mac in a <b>sandbox</b>: they see the checkout and the tools on your login shell’s PATH, not your home folder, your credentials
            or the keychain. Setup may use the network to download dependencies; tests and lint reach only this Mac (<code>localhost</code>). They run only
            while <code>code.run</code> is above Observe in Settings › Autonomy.
          </li>
        </ul>
      </HowTo>
      {codeRunOff && repos?.some((r) => r.testCommand || r.lintCommand || r.setupCommand) && (
        <div className="chip danger" data-testid="code-run-off">
          Commands are off: code.run is set to Observe (Settings › Autonomy), so pipelines and on-call fixes for these repos stop before running them.
        </div>
      )}
      <AutoRepos onChanged={load} />
      <IssueWorkCard />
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
      {(repos?.length ?? 0) > 8 && (
        <input
          aria-label="Filter repos"
          placeholder={`Filter ${repos!.length} repos`}
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          style={{ width: 260 }}
        />
      )}
      {(repos ?? [])
        .filter((r) => !filter.trim() || r.slug.toLowerCase().includes(filter.trim().toLowerCase()))
        .map((r) => (
          <div key={r.id} className="card stack small" data-repo={r.slug} style={{ gap: 6 }}>
            <div className="row">
              <strong>{r.slug}</strong>
              {r.defaultBranch && <span className="chip">{r.defaultBranch}</span>}
              {r.source !== 'manual' && (
                <span className="chip" title="Added by Brian; Remove keeps it from being added again">
                  auto · {r.source === 'prs' ? 'from PRs' : r.source === 'team' ? 'team repo' : 'local clone'}
                </span>
              )}
              <span className="spacer" />
              <button
                className="link"
                onClick={() =>
                  confirm(`Remove ${r.slug} from Brian? Its clone and your checkout stay on disk, and Brian won't add it again by itself.`) &&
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
            <SuggestCommands repo={r} onApplied={load} />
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
            <RelatedField value={r.related} onSave={(related) => run(`rel-${r.id}`, api.invoke('repos:update', { id: r.id, patch: { related } }), 'Saved')} />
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

/** Automatic adding: PR repos every poll, the selected teams' repos daily, clones under the home folder. */
function AutoRepos({ onChanged }: { onChanged(): void }) {
  const { showError, notify } = useData('showError', 'notify');
  const [info, setInfo] = useState<RepoDiscoveryInfo | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api.invoke('repos:discovery').then(setInfo).catch(showError);
  }, [showError]);
  if (!info) return null;
  const act = (p: Promise<string>) => {
    setBusy(true);
    p.then((msg) => {
      notify(msg);
      onChanged();
      return api.invoke('repos:discovery').then(setInfo);
    })
      .catch(showError)
      .finally(() => setBusy(false));
  };
  return (
    <div className="card stack small" data-testid="auto-repos">
      <label className="row">
        <input
          type="checkbox"
          checked={info.enabled}
          onChange={(e) => api.invoke('repos:setDiscovery', { enabled: e.target.checked }).then(setInfo).catch(showError)}
        />
        <strong>Add repos automatically</strong>
      </label>
      <span className="muted">
        Repos with PRs in your PRs list, your selected teams&apos; repos (Settings › GitHub; checked daily, skipping archived ones and repos untouched for a
        year) and clones Brian finds under your home folder. Nothing is cloned until a review or fix needs it, and commands are never filled in for you.
      </span>
      <div className="row wrap">
        <button
          disabled={busy || !info.enabled}
          onClick={() => act(api.invoke('repos:discoverNow').then((r) => (r.added ? `Added ${r.added} repos` : 'No new repos')))}
        >
          Check now
        </button>
        <button
          disabled={busy}
          onClick={() => act(api.invoke('repos:scanClones').then((r) => `Found ${r.linked} clones of listed repos; added ${r.added} repos`))}
        >
          Scan for clones
        </button>
        <span className="muted">
          {info.teamCheckedAt ? `Teams checked ${formatRelative(info.teamCheckedAt)}` : 'Teams not checked yet'}
          {info.clonesScannedAt ? ` · clones scanned ${formatRelative(info.clonesScannedAt)}` : ''}
        </span>
      </div>
      {info.dismissed.length > 0 && (
        <details>
          <summary className="muted">Removed, not added again ({info.dismissed.length})</summary>
          <div className="row wrap" style={{ marginTop: 6 }}>
            {info.dismissed.map((s) => (
              <span key={s} className="chip">
                {s}{' '}
                <button className="link" onClick={() => api.invoke('repos:undismiss', { slug: s }).then(setInfo).catch(showError)}>
                  allow again
                </button>
              </span>
            ))}
          </div>
        </details>
      )}
    </div>
  );
}

/** Commands read from the repo's manifests, applied only on a click (pipelines and fixes run them). */
function SuggestCommands({ repo, onApplied }: { repo: RepoInfo; onApplied(): void }) {
  const { showError, notify } = useData('showError', 'notify');
  const [s, setS] = useState<InvokeResponse<'repos:suggestCommands'> | null>(null);
  const [busy, setBusy] = useState(false);
  if (repo.testCommand && repo.lintCommand && repo.setupCommand) return null;
  const fill = s
    ? (
        [
          ['testCommand', 'Test'],
          ['lintCommand', 'Lint'],
          ['setupCommand', 'Setup'],
        ] as const
      ).filter(([k]) => s[k] && !repo[k])
    : [];
  return (
    <div className="row wrap small" data-testid="suggest-commands">
      {!s ? (
        <button
          className="link"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            api
              .invoke('repos:suggestCommands', { id: repo.id })
              .then(setS)
              .catch(showError)
              .finally(() => setBusy(false));
          }}
        >
          {busy ? 'Reading the repo…' : 'Suggest commands'}
        </button>
      ) : fill.length ? (
        <>
          <span className="muted">From {s.from.join(', ')}:</span>
          {fill.map(([k, label]) => (
            <span key={k} className="chip">
              {label}: <code>{s[k]}</code>
            </span>
          ))}
          <button
            onClick={() =>
              api
                .invoke('repos:update', { id: repo.id, patch: Object.fromEntries(fill.map(([k]) => [k, s[k]])) })
                .then(() => {
                  notify(`Saved commands for ${repo.slug}`);
                  setS(null);
                  onApplied();
                })
                .catch(showError)
            }
          >
            Use these
          </button>
          <button className="link" onClick={() => setS(null)}>
            Dismiss
          </button>
        </>
      ) : (
        <span className="muted">No commands found in its manifests.</span>
      )}
    </div>
  );
}

/** Repos a review of this one always reads (comma-separated owner/repo; saved on blur or Enter). */
function RelatedField({ value, onSave }: { value: string[]; onSave(v: string[]): void }) {
  const { showError } = useData('showError');
  const [v, setV] = useState(value.join(', '));
  useEffect(() => setV(value.join(', ')), [value]);
  const save = () => {
    const list = [
      ...new Set(
        v
          .split(/[\s,]+/)
          .map((x) => x.trim())
          .filter(Boolean),
      ),
    ];
    const bad = list.filter((x) => !/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(x));
    if (bad.length) return showError(new Error(`Not owner/repo: ${bad.join(', ')}`));
    if (list.join(',') !== value.join(',')) onSave(list);
  };
  return (
    <label className="row" title="Agent reviews of this repo also read these (read-only, default branch), besides repos the PR names">
      Related repos
      <input
        aria-label="Related repos"
        placeholder="owner/repo, owner/other"
        value={v}
        style={{ flex: 1, minWidth: 260 }}
        onChange={(e) => setV(e.target.value)}
        onBlur={save}
        onKeyDown={(e) => e.key === 'Enter' && save()}
      />
    </label>
  );
}
