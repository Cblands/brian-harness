import { useCallback, useEffect, useMemo, useState } from 'react';
import { AUTONOMY_LABELS, AUTONOMY_LEVELS, type AutonomyLevel } from '@shared/autonomy';
import {
  STAGE_KINDS,
  STAGE_LABELS,
  STAGE_WRITES,
  blankStage,
  defaultStages,
  effectiveStageLevel,
  stageTitle,
  type Pipeline,
  type PipelineInput,
  type PipelineStage,
  type ReviewPass,
  type RepoInfo,
  type StageKind,
} from '@shared/pipelines';
import { api } from '../api';
import { levelOf, modelKey, parseModelKey, selectableModels, useData } from '../stores/data';
import { HowTo } from '../components/HowTo';
import { AccountPicker, ModelPicker } from './Chat';

const WRITE_LABEL: Record<string, string> = {
  'github.push': 'Push the fix',
  'github.comment_actions': 'Reply to and resolve threads',
  'github.merge': 'Merge the PR',
};

const BUILTIN_PERSONA: Partial<Record<StageKind, string>> = {
  review: 'Code Review Engineer (pass 1), Review Validator (later passes)',
  comments: 'PR Comment Resolver',
};

/** Settings › Pipelines: the default pipeline, others, and which repos use them. */
export function PipelinesPanel() {
  const { showError } = useData('showError');
  const [pipelines, setPipelines] = useState<Pipeline[] | null>(null);
  const [repos, setRepos] = useState<RepoInfo[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const load = useCallback(() => {
    api.invoke('pipelines:list').then(setPipelines).catch(showError);
    api.invoke('repos:list').then(setRepos).catch(showError);
  }, [showError]);
  useEffect(load, [load]);
  const current = pipelines?.find((p) => p.id === selected) ?? null;
  const create = (from: Pipeline | null) =>
    api
      .invoke('pipelines:create', {
        name: from ? `${from.name} (copy)` : 'New pipeline',
        stages: from ? from.stages : defaultStages(),
        maxFixCycles: from?.maxFixCycles ?? 2,
        autoStart: false,
        diversity: from?.diversity ?? true,
        budgetUsd: from?.budgetUsd ?? null,
      })
      .then((p) => {
        setSelected(p.id);
        load();
      })
      .catch(showError);

  return (
    <div className="stack" data-testid="pipelines-panel">
      <HowTo id="pipelines" title="How PR pipelines work">
        <p>
          A pipeline carries one of <b>your own</b> PRs from review to “ready to merge”: a review, validator passes that confirm or dismiss each finding, a
          coding agent that fixes the confirmed ones, CI and review comments, a final check, and a gate where you decide. Start one from a PR’s <b>Actions ▾</b>{' '}
          menu in the PRs tab. Teammates’ PRs never get one.
        </p>
        <h4>Stages</h4>
        <ul>
          {STAGE_KINDS.map((k) => (
            <li key={k}>
              <b>{STAGE_LABELS[k].label}</b>: {STAGE_LABELS[k].explain}
            </li>
          ))}
        </ul>
        <h4>You stay in charge</h4>
        <ul>
          <li>
            Every stage waits for your <b>Continue</b> (in the Inbox or on the PR row) unless you untick <i>Wait for my approval</i>. Start counts as approving
            the first stage.
          </li>
          <li>
            Writes are proposals under <b>Settings › Autonomy</b>: pushing (<code>github.push</code>), replies (<code>github.comment_actions</code>) and merging
            (<code>github.merge</code>). A stage’s override can only lower those levels. The gate proposes the merge at <i>Act with approval</i> at most unless
            you raise it here. Reviews of your own PR are never posted.
          </li>
          <li>
            After <b>max fix cycles</b> rounds of fix → CI → check without converging, the run pauses: “Needs a human”. A <b>budget</b> pauses it once its model
            spend reaches the limit.
          </li>
          <li>
            <b>Diversity</b>: stages without a chosen model use a different provider (or model) than the stage before, so a second opinion really is a second
            opinion. Fixes need a Claude Code or Codex subscription account.
          </li>
        </ul>
        <p>
          Configure each repository’s test, lint and setup commands in <b>Settings › Repos</b>: validators may run the tests, and a fix is only committed when
          the tests pass. Each repo uses the default pipeline unless you assign another.
        </p>
      </HowTo>
      <table data-testid="pipelines">
        <thead>
          <tr>
            <th>Pipeline</th>
            <th>Stages</th>
            <th>Used by</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {(pipelines ?? []).map((p) => {
            const used = repos.filter((r) => r.pipelineId === p.id).map((r) => r.slug);
            return (
              <tr key={p.id} data-pipeline={p.name} className={p.id === selected ? 'highlight' : ''}>
                <td>
                  <button className="link" onClick={() => setSelected(p.id)}>
                    {p.name}
                  </button>
                  {p.isDefault && (
                    <span className="chip accent" style={{ marginLeft: 6 }}>
                      default
                    </span>
                  )}
                  {p.autoStart && (
                    <span className="chip" style={{ marginLeft: 6 }}>
                      auto-start
                    </span>
                  )}
                </td>
                <td className="small">{p.stages.map(stageTitle).join(' → ')}</td>
                <td className="small">
                  {p.isDefault ? (used.length ? `${used.join(', ')} and every other repo` : 'every repo without its own') : used.join(', ') || '—'}
                </td>
                <td>
                  <button onClick={() => void create(p)}>Duplicate</button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <div className="row">
        <button onClick={() => void create(null)}>+ New pipeline</button>
      </div>
      {current && (
        <PipelineEditor
          key={current.id + current.updatedAt}
          pipeline={current}
          repos={repos}
          onChanged={load}
          onDeleted={() => {
            setSelected(null);
            load();
          }}
        />
      )}
    </div>
  );
}

function PipelineEditor({ pipeline, repos, onChanged, onDeleted }: { pipeline: Pipeline; repos: RepoInfo[]; onChanged(): void; onDeleted(): void }) {
  const { showError, notify } = useData('showError', 'notify');
  const [f, setF] = useState<PipelineInput>({
    name: pipeline.name,
    stages: pipeline.stages,
    maxFixCycles: pipeline.maxFixCycles,
    autoStart: pipeline.autoStart,
    diversity: pipeline.diversity,
    budgetUsd: pipeline.budgetUsd,
  });
  const [dirty, setDirty] = useState(false);
  const [drag, setDrag] = useState<number | null>(null);
  const [addKind, setAddKind] = useState<StageKind>('review');
  const set = (patch: Partial<PipelineInput>) => {
    setF((x) => ({ ...x, ...patch }));
    setDirty(true);
  };
  const setStage = (i: number, s: PipelineStage) => set({ stages: f.stages.map((x, k) => (k === i ? s : x)) });
  const move = (from: number, to: number) => {
    if (to < 0 || to >= f.stages.length || from === to) return;
    const next = [...f.stages];
    const [s] = next.splice(from, 1);
    next.splice(to, 0, s!);
    set({ stages: next });
  };
  const save = () =>
    api
      .invoke('pipelines:update', { id: pipeline.id, patch: f })
      .then(() => {
        setDirty(false);
        notify('Pipeline saved');
        onChanged();
      })
      .catch(showError);
  const remove = () => {
    if (!confirm(`Delete the pipeline "${pipeline.name}"? Repos using it go back to the default. Runs already started keep their copy.`)) return;
    api.invoke('pipelines:delete', { id: pipeline.id }).then(onDeleted).catch(showError);
  };
  const assign = (repoId: string, pipelineId: string | null) =>
    api.invoke('repos:update', { id: repoId, patch: { pipelineId } }).then(onChanged).catch(showError);
  const used = repos.filter((r) => r.pipelineId === pipeline.id);
  const free = repos.filter((r) => r.pipelineId !== pipeline.id);

  return (
    <div className="card stack" data-testid="pipeline-editor">
      <div className="row">
        <strong>Edit {pipeline.name}</strong>
        {pipeline.isDefault ? (
          <span className="chip accent">default</span>
        ) : (
          <button className="link" onClick={() => api.invoke('pipelines:setDefault', { id: pipeline.id }).then(onChanged).catch(showError)}>
            Make default
          </button>
        )}
        <span className="spacer" />
        {dirty && <span className="muted small">Unsaved changes</span>}
      </div>
      <div className="row wrap small">
        <label className="stack">
          Name
          <input value={f.name} onChange={(e) => set({ name: e.target.value })} />
        </label>
        <label className="stack" title="Fix → CI → check rounds before the run pauses for you">
          Max fix cycles
          <input
            type="number"
            min={1}
            max={10}
            style={{ width: 80 }}
            value={f.maxFixCycles}
            onChange={(e) => set({ maxFixCycles: Math.max(1, Math.min(10, Number(e.target.value) || 1)) })}
          />
        </label>
        <label className="stack" title="Pause the run once its model spend reaches this">
          Budget per run (USD)
          <input
            type="number"
            min={0}
            step={0.5}
            style={{ width: 110 }}
            placeholder="no limit"
            value={f.budgetUsd ?? ''}
            onChange={(e) => set({ budgetUsd: e.target.value === '' ? null : Math.max(0, Number(e.target.value)) })}
          />
        </label>
      </div>
      <label className="row small">
        <input type="checkbox" checked={f.autoStart} onChange={(e) => set({ autoStart: e.target.checked })} />
        Auto-start on my new PRs (and drafts marked ready for review); the first stage still waits for approval if it is set to wait
      </label>
      <label className="row small">
        <input type="checkbox" checked={f.diversity} onChange={(e) => set({ diversity: e.target.checked })} />
        Diversity: stages without a chosen model use a different provider or model than the stage before
      </label>

      <strong className="small">Stages (drag to reorder)</strong>
      {f.stages.map((s, i) => (
        <div
          key={i}
          draggable
          onDragStart={() => setDrag(i)}
          onDragOver={(e) => e.preventDefault()}
          onDrop={() => {
            if (drag !== null) move(drag, i);
            setDrag(null);
          }}
          onDragEnd={() => setDrag(null)}
          style={{ opacity: drag === i ? 0.5 : 1 }}
        >
          <StageCard
            index={i}
            stage={s}
            last={i === f.stages.length - 1}
            onChange={(x) => setStage(i, x)}
            onMove={(d) => move(i, i + d)}
            onRemove={() => set({ stages: f.stages.filter((_, k) => k !== i) })}
          />
        </div>
      ))}
      <div className="row small">
        <select aria-label="Stage kind" value={addKind} onChange={(e) => setAddKind(e.target.value as StageKind)}>
          {STAGE_KINDS.map((k) => (
            <option key={k} value={k}>
              {STAGE_LABELS[k].label}
            </option>
          ))}
        </select>
        <button onClick={() => set({ stages: [...f.stages, blankStage(addKind)] })}>Add stage</button>
        <button className="link" onClick={() => confirm('Replace the stages with the default ones?') && set({ stages: defaultStages() })}>
          Reset to the default stages
        </button>
      </div>

      <div className="stack small">
        <strong>Repos</strong>
        <span className="muted">
          {pipeline.isDefault ? 'Every repo without its own pipeline uses this one.' : 'Only the repos below use this pipeline.'} Repos come from Settings ›
          Repos.
        </span>
        {used.map((r) => (
          <div key={r.id} className="row">
            <code>{r.slug}</code>
            <span className="spacer" />
            <button className="link" onClick={() => void assign(r.id, null)}>
              Use the default instead
            </button>
          </div>
        ))}
        {free.length > 0 && (
          <select aria-label="Assign to a repo" value="" onChange={(e) => e.target.value && void assign(e.target.value, pipeline.id)}>
            <option value="">Use for a repo…</option>
            {free.map((r) => (
              <option key={r.id} value={r.id}>
                {r.slug}
              </option>
            ))}
          </select>
        )}
      </div>

      <div className="row">
        <button className="primary" disabled={!dirty || !f.name.trim() || !f.stages.length} onClick={save}>
          Save
        </button>
        <span className="spacer" />
        {!pipeline.isDefault && (
          <button className="danger" onClick={remove}>
            Delete
          </button>
        )}
      </div>
    </div>
  );
}

function StageCard({
  index,
  stage: s,
  last,
  onChange,
  onMove,
  onRemove,
}: {
  index: number;
  stage: PipelineStage;
  last: boolean;
  onChange(s: PipelineStage): void;
  onMove(delta: number): void;
  onRemove(): void;
}) {
  const {
    personas,
    accounts,
    models: allModels,
    providers,
    taskTypes,
    tools: registry,
  } = useData('personas', 'accounts', 'models', 'providers', 'taskTypes', 'tools');
  const models = useMemo(() => selectableModels(allModels, providers), [allModels, providers]);
  const cli = s.kind === 'apply';
  const usable = cli ? accounts.filter((a) => a.kind === 'cli') : accounts;
  const account = accounts.find((a) => a.id === s.accountId) ?? null;
  const set = (patch: Partial<PipelineStage>) => onChange({ ...s, ...patch });
  const params = (patch: Partial<PipelineStage['params']>) => set({ params: { ...s.params, ...patch } });
  const hasModel = s.kind === 'review' || s.kind === 'apply' || s.kind === 'comments';
  const mergeLevel = s.params.mergeLevel ?? 'act_with_approval';
  const passes = Math.max(1, s.params.maxPasses ?? (s.params.validatorOnly ? 1 : 2));
  const setPass = (k: number, patch: Partial<ReviewPass>) => {
    const list: ReviewPass[] = Array.from(
      { length: passes },
      (_, i) => s.params.passes?.[i] ?? { personaId: null, providerId: null, accountId: null, modelId: null },
    );
    list[k] = { ...list[k]!, ...patch };
    params({ passes: list });
  };
  return (
    <div className="card stack small" data-stage={s.kind} style={{ gap: 6 }}>
      <div className="row">
        <span className="muted" title="Drag to reorder" style={{ cursor: 'grab' }}>
          ⋮⋮
        </span>
        <strong>
          {index + 1}. {stageTitle(s)}
        </strong>
        <select aria-label="Stage kind" value={s.kind} onChange={(e) => onChange({ ...blankStage(e.target.value as StageKind), pause: s.pause })}>
          {STAGE_KINDS.map((k) => (
            <option key={k} value={k}>
              {STAGE_LABELS[k].label}
            </option>
          ))}
        </select>
        <span className="spacer" />
        <button className="link" aria-label="Move up" onClick={() => onMove(-1)}>
          ↑
        </button>
        <button className="link" aria-label="Move down" onClick={() => onMove(1)}>
          ↓
        </button>
        <button className="link" onClick={onRemove}>
          Remove
        </button>
      </div>
      <span className="muted">{STAGE_LABELS[s.kind].explain}</span>
      {s.kind === 'gate' ? (
        <span className="muted">A gate always waits for you.</span>
      ) : (
        <label className="row">
          <input type="checkbox" checked={s.pause} onChange={(e) => set({ pause: e.target.checked })} />
          Wait for my approval before this stage
        </label>
      )}

      {hasModel && (
        <div className="row wrap">
          <select aria-label="Persona" value={s.personaId ?? ''} onChange={(e) => set({ personaId: e.target.value || null })}>
            <option value="">
              {s.kind === 'review' && s.params.validatorOnly
                ? 'Built-in: Review Validator'
                : BUILTIN_PERSONA[s.kind]
                  ? `Built-in: ${BUILTIN_PERSONA[s.kind]}`
                  : 'No extra persona'}
            </option>
            {personas.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          <AccountPicker accounts={usable} providers={providers} modelId={s.modelId} value={s.accountId} onChange={(accountId) => set({ accountId })} />
          <ModelPicker
            models={cli ? models.filter((m) => m.provider === 'anthropic' || m.provider === 'openai') : models}
            providers={providers}
            account={account}
            value={s.modelId && s.providerId ? modelKey(s.providerId, s.modelId) : ''}
            onChange={(k) => {
              const m = parseModelKey(k);
              set({ providerId: m?.providerId ?? null, modelId: m?.modelId ?? null });
            }}
          />
          {cli && <span className="muted">needs a Claude Code or Codex subscription account</span>}
        </div>
      )}

      {s.kind === 'review' && (
        <div className="stack" style={{ gap: 4 }}>
          <div className="row wrap">
            <label className="row">
              Passes
              <input
                type="number"
                min={1}
                max={5}
                style={{ width: 60 }}
                value={passes}
                onChange={(e) => params({ maxPasses: Math.max(1, Math.min(5, Number(e.target.value) || 1)) })}
              />
            </label>
            <label className="row">
              <input type="checkbox" checked={!!s.params.validatorOnly} onChange={(e) => params({ validatorOnly: e.target.checked })} />
              Validators only (check the fixes on the new diff)
            </label>
            <label className="row">
              <input
                type="checkbox"
                checked={s.params.stopWhenNoNewConfirmed !== false}
                onChange={(e) => params({ stopWhenNoNewConfirmed: e.target.checked })}
              />
              Stop early when a pass finds nothing new
            </label>
          </div>
          <details>
            <summary className="muted">Per-pass persona and model (optional)</summary>
            {Array.from({ length: passes }, (_, k) => {
              const p = s.params.passes?.[k];
              return (
                <div key={k} className="row wrap">
                  <span style={{ width: 120 }}>
                    Pass {k + 1}: {k === 0 && !s.params.validatorOnly ? 'reviewer' : 'validator'}
                  </span>
                  <select aria-label={`Pass ${k + 1} persona`} value={p?.personaId ?? ''} onChange={(e) => setPass(k, { personaId: e.target.value || null })}>
                    <option value="">Stage / built-in persona</option>
                    {personas.map((x) => (
                      <option key={x.id} value={x.id}>
                        {x.name}
                      </option>
                    ))}
                  </select>
                  <ModelPicker
                    models={models}
                    providers={providers}
                    account={null}
                    value={p?.modelId && p.providerId ? modelKey(p.providerId, p.modelId) : ''}
                    onChange={(key) => {
                      const m = parseModelKey(key);
                      setPass(k, { providerId: m?.providerId ?? null, modelId: m?.modelId ?? null });
                    }}
                  />
                </div>
              );
            })}
          </details>
        </div>
      )}
      {s.kind === 'ci_watch' && (
        <label className="row">
          Give up waiting after
          <input
            type="number"
            min={5}
            max={720}
            style={{ width: 70 }}
            value={s.params.timeoutMinutes ?? 60}
            onChange={(e) => params({ timeoutMinutes: Math.max(5, Number(e.target.value) || 60) })}
          />
          minutes
        </label>
      )}
      {s.kind === 'gate' && (
        <div className="stack" style={{ gap: 4 }}>
          <label className="row">
            Message
            <input style={{ flex: 1 }} value={s.params.message ?? ''} onChange={(e) => params({ message: e.target.value })} />
          </label>
          {last && (
            <label className="row wrap">
              Merge proposed here may at most
              <select aria-label="Merge level" value={mergeLevel} onChange={(e) => params({ mergeLevel: e.target.value as AutonomyLevel })}>
                {AUTONOMY_LEVELS.map((l) => (
                  <option key={l} value={l}>
                    {AUTONOMY_LABELS[l].label}
                    {l === 'act_with_approval' ? ' (default)' : ''}
                  </option>
                ))}
              </select>
              {mergeLevel === 'act_and_report' && (
                <span className="chip danger" data-testid="merge-warning">
                  Brian will merge without asking when Settings › Autonomy also allows github.merge to
                </span>
              )}
            </label>
          )}
        </div>
      )}

      {STAGE_WRITES[s.kind].length > 0 && (
        <div className="stack" style={{ gap: 2 }}>
          {STAGE_WRITES[s.kind]
            .filter((k) => k !== 'github.merge' || last)
            .map((k) => {
              const kind = levelOf(taskTypes, k);
              const eff = effectiveStageLevel(kind, s, k);
              return (
                <span key={k} className="row wrap" data-write={k}>
                  {WRITE_LABEL[k] ?? k} (<code>{k}</code>): {AUTONOMY_LABELS[kind].label} in Settings › Autonomy
                  {eff !== kind && <> → {AUTONOMY_LABELS[eff].label} here</>}
                  {eff === 'observe' && <span className="chip danger">won’t happen</span>}
                </span>
              );
            })}
          <label className="row">
            Lower this stage’s writes to
            <select
              aria-label="Autonomy override"
              value={s.autonomyOverride ?? ''}
              onChange={(e) => set({ autonomyOverride: (e.target.value || null) as AutonomyLevel | null })}
            >
              <option value="">no override</option>
              {AUTONOMY_LEVELS.map((l) => (
                <option key={l} value={l}>
                  {AUTONOMY_LABELS[l].label}
                </option>
              ))}
            </select>
            <span className="muted">(only ever lowers)</span>
          </label>
        </div>
      )}

      {(s.kind === 'review' || s.kind === 'comments') && registry.length > 0 && (
        <details>
          <summary className="muted">Extra tools for model turns in this stage ({s.tools.length})</summary>
          <div className="row wrap">
            {registry
              .filter((t) => t.readOnly)
              .map((t) => (
                <label key={t.name} className="row" title={t.description}>
                  <input
                    type="checkbox"
                    checked={s.tools.includes(t.name)}
                    onChange={(e) => set({ tools: e.target.checked ? [...s.tools, t.name] : s.tools.filter((n) => n !== t.name) })}
                  />
                  <code>{t.name}</code>
                </label>
              ))}
          </div>
        </details>
      )}
    </div>
  );
}
