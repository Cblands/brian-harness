import { useEffect, useRef } from 'react';
import { stageTitle, type PipelineRun, type StageRun } from '@shared/pipelines';
import { api, formatRelative } from '../api';
import { useIpcQuery } from '../hooks/useIpcQuery';
import { useData } from '../stores/data';

const RUN_TONE: Record<PipelineRun['status'], string> = {
  running: 'accent',
  waiting_approval: 'warn',
  paused: 'warn',
  done: 'ok',
  failed: 'danger',
  stopped: '',
};

const STAGE_TONE: Record<StageRun['status'], string> = { running: 'accent', waiting: 'warn', done: 'ok', failed: 'danger', stopped: '', skipped: '' };

export const runLabel = (s: PipelineRun['status']) => (s === 'waiting_approval' ? 'waiting' : s);

const usd = (n: number) => `$${n.toFixed(n < 1 ? 3 : 2)}`;

/** Run controls: Continue (a stage or gate waiting for you), Pause, Resume, Stop. */
export function RunControls({
  run,
  compact = false,
}: {
  run: Pick<PipelineRun, 'id' | 'status'> & { waitingOn: PipelineRun['state']['waitingOn']; lastGate?: boolean };
  compact?: boolean;
}) {
  const { showError, notify } = useData('showError', 'notify');
  const act = (p: Promise<unknown>, done: string) => p.then(() => notify(done)).catch(showError);
  const active = run.status === 'running' || run.status === 'waiting_approval' || run.status === 'paused';
  if (!active) return null;
  return (
    <span className="row" style={{ gap: 4 }}>
      {run.status === 'waiting_approval' && (run.waitingOn === 'stage' || run.waitingOn === 'gate') && (
        <button className="primary small-btn" onClick={() => void act(api.invoke('pipelineRuns:approve', { runId: run.id }), 'Continuing')}>
          {run.waitingOn === 'gate' && run.lastGate ? 'Done' : 'Continue'}
        </button>
      )}
      {run.status === 'paused' && (
        <button className="primary small-btn" onClick={() => void act(api.invoke('pipelineRuns:resume', { runId: run.id }), 'Resumed')}>
          Resume
        </button>
      )}
      {!compact && (run.status === 'running' || run.status === 'waiting_approval') && (
        <button
          className="small-btn"
          title="Let the current stage finish, then wait"
          onClick={() => void act(api.invoke('pipelineRuns:pause', { runId: run.id }), 'Pausing after this stage')}
        >
          Pause
        </button>
      )}
      <button
        className="small-btn danger"
        title="Stop the run: cancels the current stage and discards fixes that weren't pushed"
        onClick={() =>
          confirm('Stop this pipeline run? The current stage is cancelled and unpushed fixes are discarded.') &&
          void act(api.invoke('pipelineRuns:stop', { runId: run.id }), 'Pipeline stopped')
        }
      >
        Stop
      </button>
    </span>
  );
}

/** A PR's pipeline runs: the stage timeline with models, costs and links to every artifact. */
export function PipelineDrawer({ prId, title, onClose }: { prId: string; title: string; onClose(): void }) {
  const { showError, navigate } = useData('showError', 'navigate');
  const { data } = useIpcQuery('pipelineRuns:forPr', { args: { prId }, on: 'pipelines:changed', onError: showError });
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);
  const { accounts } = useData.getState();
  const label = (id: string | null) => (id ? (accounts.find((a) => a.id === id)?.label ?? 'deleted account') : null);

  return (
    <div className="drawer" ref={ref} role="dialog" aria-label={`Pipeline: ${title}`} data-testid="pipeline-drawer">
      <div className="row">
        <strong>Pipeline · {title}</strong>
        <span className="spacer" />
        <button className="link" onClick={onClose}>
          Close
        </button>
      </div>
      {!data ? (
        <div className="muted small cursor">Loading</div>
      ) : data.runs.length === 0 ? (
        <div className="muted small">No pipeline has run on this PR. Start one from its Actions ▾ menu.</div>
      ) : (
        data.runs.map((run, i) => {
          const body = <RunTimeline run={run} stageRuns={data.stageRuns[run.id] ?? []} label={label} onOpen={navigate} />;
          return i === 0 ? (
            <div key={run.id}>{body}</div>
          ) : (
            <details key={run.id} className="small">
              <summary className="muted">
                Earlier run · {runLabel(run.status)} · {formatRelative(run.startedAt)}
              </summary>
              {body}
            </details>
          );
        })
      )}
    </div>
  );
}

function RunTimeline({
  run,
  stageRuns,
  label,
  onOpen,
}: {
  run: PipelineRun;
  stageRuns: StageRun[];
  label(id: string | null): string | null;
  onOpen: ReturnType<typeof useData.getState>['navigate'];
}) {
  const stages = run.pipeline.stages;
  const budget = run.pipeline.budgetUsd;
  return (
    <div className="stack small" data-run={run.status} style={{ gap: 6 }}>
      <div className="row wrap">
        <strong>{run.pipeline.name}</strong>
        <span className={`chip ${RUN_TONE[run.status]}`}>{runLabel(run.status)}</span>
        <span className="muted">
          stage {Math.min(run.currentStage + 1, stages.length)} of {stages.length}
          {run.cycle ? ` · fix cycle ${run.cycle + 1} of ${run.pipeline.maxFixCycles}` : ''} · {usd(run.costUsd)}
          {budget !== null ? ` of ${usd(budget)}` : ''} · started {formatRelative(run.startedAt)}
        </span>
        <span className="spacer" />
        <RunControls run={{ id: run.id, status: run.status, waitingOn: run.state.waitingOn, lastGate: run.currentStage === stages.length - 1 }} />
      </div>
      {(run.waitReason || run.summary) && <div className={run.status === 'paused' ? 'error-text' : 'muted'}>{run.waitReason ?? run.summary}</div>}
      {run.state.pending.length > 0 && (
        <div className="muted">
          Waiting to be fixed: {run.state.pending.map((f) => `${f.id}${f.path ? ` (${f.path}${f.line ? `:${f.line}` : ''})` : ''}`).join(', ')}
        </div>
      )}
      <ol className="timeline" style={{ margin: 0, paddingLeft: 18 }}>
        {stages.map((s, i) => {
          const runs = stageRuns.filter((x) => x.stageIndex === i);
          const current = i === run.currentStage && (run.status === 'running' || run.status === 'waiting_approval' || run.status === 'paused');
          return (
            <li key={i} data-stage={s.kind} style={{ fontWeight: current ? 600 : undefined }}>
              {stageTitle(s)}
              {s.pause && s.kind !== 'gate' ? <span className="muted"> · waits for approval</span> : null}
              {runs.length === 0 && <span className="muted"> · {i < run.currentStage ? 'skipped' : 'not started'}</span>}
              {runs.map((x) => (
                <div key={x.id} className="row wrap" style={{ fontWeight: 400, gap: 6 }} data-stage-run={x.status}>
                  <span className={`chip ${STAGE_TONE[x.status]}`}>{x.status}</span>
                  {x.pass > 1 && <span>pass {x.pass}</span>}
                  {x.cycle > 0 && <span className="muted">cycle {x.cycle + 1}</span>}
                  {(x.providerId || x.accountId) && (
                    <span className="muted" title={x.choice ?? undefined}>
                      {[x.providerId, x.modelId ?? 'default model', label(x.accountId)].filter(Boolean).join(' · ')}
                    </span>
                  )}
                  {x.costUsd > 0 && <span className="muted">{usd(x.costUsd)}</span>}
                  <span>{x.summary ?? x.errorText ?? ''}</span>
                  {x.noteId && (
                    <button className="link" onClick={() => onOpen({ view: 'note', id: x.noteId! })}>
                      report
                    </button>
                  )}
                  {x.stageKind !== 'gate' && (
                    <button className="link" onClick={() => onOpen({ view: 'processes', focusId: x.id })}>
                      log
                    </button>
                  )}
                  {x.proposalId && x.status === 'waiting' && (
                    <button className="link" onClick={() => onOpen({ view: 'inbox' })}>
                      approve in Inbox
                    </button>
                  )}
                </div>
              ))}
            </li>
          );
        })}
      </ol>
    </div>
  );
}
