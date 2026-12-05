import { useCallback } from 'react';
import type { InvokeRequest } from '@shared/ipc';
import { BRAIN_LIMITS } from '@shared/brain';
import { api } from '../api';
import { useIpcQuery } from '../hooks/useIpcQuery';
import { useData } from '../stores/data';

/** Settings › Brain: embeddings, auto-context, digests, learning from its own work and the nightly consolidation. */
export function BrainSettingsPanel() {
  const { showError, accounts, navigate } = useData('showError', 'accounts', 'navigate');
  const { data: s, reload: reloadSettings, setData: setS } = useIpcQuery('brain:settings', { on: 'brain:changed', onError: showError });
  const { data: status, reload: reloadStatus } = useIpcQuery('brain:status', { on: 'brain:changed', onError: showError });
  const load = useCallback(() => {
    reloadSettings();
    reloadStatus();
  }, [reloadSettings, reloadStatus]);
  if (!s || !status) return null;
  const save = (patch: InvokeRequest<'brain:setSettings'>) => void api.invoke('brain:setSettings', patch).then(setS).then(load).catch(showError);
  const embedAccounts = accounts.filter((a) => a.kind === 'api' && a.family === 'openai');
  const embeddingsOn = s.embeddings ?? !!s.embeddingAccountId;
  return (
    <div className="stack" style={{ maxWidth: 820 }} data-testid="brain-settings">
      <section className="card stack">
        <h2 style={{ margin: 0 }}>Embeddings</h2>
        <p className="muted small">
          Optional. With embeddings, brain search and auto-context also match by meaning. Note titles and bodies (secret-looking strings redacted) and the text
          being searched for are sent to the account below ({status.model}); vectors are stored on this Mac. Without them everything works on words alone.
        </p>
        <label className="row small">
          Account{' '}
          <select aria-label="Embedding account" value={s.embeddingAccountId ?? ''} onChange={(e) => save({ embeddingAccountId: e.target.value || null })}>
            <option value="">None</option>
            {embedAccounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.label}
              </option>
            ))}
          </select>
          {!embedAccounts.length && <span className="muted">needs an OpenAI (or compatible) API-key account in Settings › Accounts</span>}
        </label>
        <label className="row small">
          <input
            type="checkbox"
            aria-label="Use embeddings"
            checked={embeddingsOn}
            disabled={!s.embeddingAccountId}
            onChange={(e) => save({ embeddings: e.target.checked })}
          />
          Use embeddings
        </label>
        <div className="small" data-testid="brain-embed-status">
          {status.vector.available ? (
            <>
              sqlite-vec {status.vector.version} · {status.embedded.toLocaleString()} of {status.notes.toLocaleString()} notes embedded (
              {status.chunks.toLocaleString()} chunks)
              {status.backfillJobId ? (
                <>
                  {' '}
                  ·{' '}
                  <button className="link" onClick={() => navigate({ view: 'processes', focusId: status.backfillJobId! })}>
                    embedding…
                  </button>
                </>
              ) : (
                s.embeddingsActive &&
                status.embedded < status.notes && (
                  <>
                    {' '}
                    ·{' '}
                    <button className="link" onClick={() => void api.invoke('brain:backfill').then(load).catch(showError)}>
                      Embed the rest
                    </button>
                  </>
                )
              )}
            </>
          ) : (
            <span className="warn">Vector search is unavailable on this Mac: {status.vector.error}. Search uses words only.</span>
          )}
          {status.lastError && <div className="error-text">Last embedding error: {status.lastError}</div>}
        </div>
      </section>
      <section className="card stack">
        <h2 style={{ margin: 0 }}>Auto-context</h2>
        <p className="muted small">Relevant notes added to each chat message (the composer&apos;s Brain switch) and agent run (its Auto-context box).</p>
        <label className="row small">
          <input
            type="checkbox"
            aria-label="Auto-context for new chats"
            checked={s.autoContextDefault}
            onChange={(e) => save({ autoContextDefault: e.target.checked })}
          />
          On for new chats
        </label>
        <label className="row small">
          At most{' '}
          <input
            type="number"
            aria-label="Notes per prompt"
            min={1}
            max={BRAIN_LIMITS.maxK}
            value={s.contextK}
            onChange={(e) => save({ contextK: Number(e.target.value) })}
            style={{ width: 60 }}
          />{' '}
          notes and{' '}
          <input
            type="number"
            aria-label="Tokens per prompt"
            min={200}
            max={BRAIN_LIMITS.maxTokens}
            step={100}
            value={s.contextMaxTokens}
            onChange={(e) => save({ contextMaxTokens: Number(e.target.value) })}
            style={{ width: 80 }}
          />{' '}
          tokens per prompt
        </label>
        <label className="row small">
          Minimum similarity (embeddings){' '}
          <input
            type="number"
            aria-label="Minimum similarity"
            min={0}
            max={1}
            step={0.05}
            value={s.contextMinSimilarity}
            onChange={(e) => save({ contextMinSimilarity: Number(e.target.value) })}
            style={{ width: 70 }}
          />
        </label>
      </section>
      <section className="card stack">
        <h2 style={{ margin: 0 }}>Digests</h2>
        <p className="muted small">
          Short summaries the cheap model (Settings › General) keeps up to date, at most hourly, when their sources change (Brain › Digests).
        </p>
        <div className="row wrap small">
          {(['repo', 'alert', 'agent'] as const).map((k) => (
            <label key={k} className="row">
              <input type="checkbox" aria-label={`Digests: ${k}`} checked={s.digests[k]} onChange={(e) => save({ digests: { [k]: e.target.checked } })} />
              {k === 'repo' ? 'Repositories' : k === 'alert' ? 'Alert runbooks' : 'Agents'}
            </label>
          ))}
        </div>
      </section>
      <section className="card stack">
        <h2 style={{ margin: 0 }}>Learning from its own work</h2>
        <label className="row small">
          <input type="checkbox" aria-label="Episodic notes" checked={s.episodic} onChange={(e) => save({ episodic: e.target.checked })} />
          After pipeline runs, investigations, review follow-ups and agent runs, note what was learned (one cheap call each)
        </label>
        <label className="row small">
          <input type="checkbox" aria-label="Voice exemplars" checked={s.exemplars} onChange={(e) => save({ exemplars: e.target.checked })} />
          Keep drafts I edit before posting (reviews and replies) as examples of my voice for later drafts
        </label>
      </section>
      <section className="card stack">
        <h2 style={{ margin: 0 }}>Nightly consolidation</h2>
        {s.consolidationCron === null ? (
          <p className="muted small">The Nightly consolidation agent was deleted.</p>
        ) : (
          <>
            <label className="row small">
              <input
                type="checkbox"
                aria-label="Nightly consolidation"
                checked={s.consolidationEnabled}
                onChange={(e) => save({ consolidationEnabled: e.target.checked })}
              />
              Merge duplicate episodic notes, drop superseded ones and suggest profile lines
            </label>
            <label className="row small">
              Schedule (cron, local time){' '}
              <input
                aria-label="Consolidation schedule"
                defaultValue={s.consolidationCron}
                key={s.consolidationCron}
                onBlur={(e) => e.target.value.trim() !== s.consolidationCron && save({ consolidationCron: e.target.value })}
                style={{ width: 140, fontFamily: 'var(--mono)' }}
              />
              <span className="muted">default 30 3 * * * (03:30)</span>
            </label>
            <label className="row small">
              Budget per run $
              <input
                type="number"
                aria-label="Consolidation budget"
                min={0.01}
                step={0.05}
                defaultValue={s.consolidationBudgetUsd}
                key={`b${s.consolidationBudgetUsd}`}
                onBlur={(e) => Number(e.target.value) !== s.consolidationBudgetUsd && save({ consolidationBudgetUsd: Number(e.target.value) })}
                style={{ width: 80 }}
              />
            </label>
          </>
        )}
      </section>
    </div>
  );
}
