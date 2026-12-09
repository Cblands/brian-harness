import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import { errorHint } from '@shared/errorHints';
import type { JobKind, ProcessLog, ProcessRow } from '@shared/types';
import { api, formatRelative } from '../api';
import { useIpcQuery } from '../hooks/useIpcQuery';
import { useVisibleInterval } from '../hooks/useVisibleInterval';
import { StopButton } from '../components/Jobs';
import { useData } from '../stores/data';

const KIND_LABEL: Record<JobKind, string> = {
  pr_review: 'PR review',
  comment_review: 'Comment review',
  comment_actions: 'Posting to GitHub',
  conflict_resolution: 'Conflict resolution',
  proposal: 'Approved action',
  agent_run: 'Agent run',
  pipeline_stage: 'Pipeline stage',
  investigation: 'Alert investigation',
  alert_fix: 'Alert fix',
  issue_work: 'Issue work',
  review_followup: 'Review follow-up',
  brain_backfill: 'Brain: embedding notes',
  brain_digest: 'Brain: digest',
};

const FINISHED_SHOWN = 50;

export function duration(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m}m ${String(s % 60).padStart(2, '0')}s` : `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
}

/** Ticks once a second while `on`. */
export function useNow(on: boolean): number {
  const [now, setNow] = useState(Date.now());
  const tick = useCallback(() => setNow(Date.now()), []);
  useVisibleInterval(tick, 1000, on);
  return now;
}

/** Background processes (reviews, comment reviews and actions, conflict resolutions) with logs. */
export function ProcessesView({ focusId }: { focusId?: string }) {
  const { jobs, showError } = useData('jobs', 'showError');
  const { data: rows, reload: load } = useIpcQuery('processes:list', { args: { limit: 500 }, on: 'jobs:changed', onError: showError });
  const [open, setOpen] = useState<Set<string>>(new Set(focusId ? [focusId] : []));
  const [showAll, setShowAll] = useState<{ completed: boolean; failed: boolean }>({ completed: false, failed: false });

  const loaded = rows !== null;
  useEffect(() => {
    if (!focusId) return;
    setOpen((o) => new Set(o).add(focusId));
    requestAnimationFrame(() => document.querySelector(`[data-process="${CSS.escape(focusId)}"]`)?.scrollIntoView({ block: 'center' }));
  }, [focusId, loaded]);

  const now = useNow(jobs.length > 0);
  if (!rows) return <div className="page" />;
  // Live state (progress, stopping) comes from the pushed job list.
  const live = new Map(jobs.map((j) => [j.id, j]));
  const merged = rows.map((r) => ({ ...r, ...(live.get(r.id) ?? {}) }) as ProcessRow);
  for (const j of jobs) if (!rows.some((r) => r.id === j.id)) merged.unshift(j);
  const pending = merged.filter((r) => r.status === 'pending').reverse();
  const running = merged.filter((r) => r.status === 'running');
  const completed = merged.filter((r) => r.status === 'completed');
  const failed = merged.filter((r) => r.status === 'failed' || r.status === 'stopped');
  const toggle = (id: string) =>
    setOpen((o) => {
      const n = new Set(o);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  const section = (title: string, list: ProcessRow[], empty: string, key?: 'completed' | 'failed') => {
    const shown = key && !showAll[key] ? list.slice(0, FINISHED_SHOWN) : list;
    return (
      <section className="proc-section" data-section={title}>
        <h2>
          {title} ({list.length})
        </h2>
        {list.length === 0 ? (
          <div className="muted small">{empty}</div>
        ) : (
          <div className="card proc-list">
            {shown.map((r) => (
              <ProcessItem key={r.id} row={r} now={now} open={open.has(r.id)} onToggle={() => toggle(r.id)} onChanged={load} focused={r.id === focusId} />
            ))}
          </div>
        )}
        {key && list.length > shown.length && (
          <button className="link small" onClick={() => setShowAll((s) => ({ ...s, [key]: true }))}>
            Show all {list.length}
          </button>
        )}
      </section>
    );
  };

  return (
    <div className="page">
      <div className="row">
        <h1 style={{ margin: 0 }}>Processes</h1>
        <span className="spacer" />
        <button
          disabled={completed.length + failed.length === 0}
          onClick={() => {
            if (confirm('Clear all finished processes and their logs? Reviews and reports themselves are kept.'))
              api.invoke('processes:clearFinished').then(load).catch(showError);
          }}
        >
          Clear finished
        </button>
      </div>
      <p className="muted small">
        Background work: PR reviews, comment reviews, comment actions posted to GitHub, and conflict resolutions. Up to 3 model or agent jobs run at once; the
        rest wait in Pending. Expand any entry for its log.
      </p>
      {focusId && !merged.some((r) => r.id === focusId) && (
        <div className="card muted small" style={{ marginTop: 12 }}>
          That item has no process entry any more (finished processes are cleared after a while, or with Clear finished).
        </div>
      )}
      {section('Running', running, 'Nothing running.')}
      {section('Pending', pending, 'Nothing waiting.')}
      {section('Failed', failed, 'No failures.', 'failed')}
      {section('Completed', completed, 'Nothing finished yet.', 'completed')}
    </div>
  );
}

function ProcessItem({
  row: r,
  now,
  open,
  onToggle,
  onChanged,
  focused,
}: {
  row: ProcessRow;
  now: number;
  open: boolean;
  onToggle(): void;
  onChanged(): void;
  focused: boolean;
}) {
  const { accounts, navigate, showError, notify, jobs } = useData('accounts', 'navigate', 'showError', 'notify', 'jobs');
  const job = jobs.find((j) => j.id === r.id) ?? null;
  const active = r.status === 'pending' || r.status === 'running';
  const account = r.accountId ? (accounts.find((a) => a.id === r.accountId)?.label ?? 'deleted account') : null;
  const took = r.startedAt ? (r.finishedAt ?? now) - r.startedAt : null;
  const hint = r.status === 'failed' ? errorHint(r.errorText) : null;
  const retry = () =>
    api
      .invoke('processes:retry', { id: r.id })
      .then(() => {
        notify('Retrying; see Running or Pending');
        onChanged();
      })
      .catch(showError);
  return (
    <div className={`proc-item${focused ? ' highlight' : ''}`} data-process={r.id}>
      <div className="proc-head">
        <button className="proc-toggle" aria-expanded={open} aria-label={open ? 'Hide log' : 'Show log'} onClick={onToggle}>
          {open ? '▾' : '▸'}
        </button>
        <span className="proc-main">
          <span className="row wrap" style={{ gap: 6 }}>
            <span className="muted small nowrap">{KIND_LABEL[r.kind]}</span>
            {r.target ? (
              <button className="link" onClick={() => navigate(r.target!)}>
                {r.title}
              </button>
            ) : (
              <strong>{r.title}</strong>
            )}
            {account && <span className="chip">{account}</span>}
            {r.modelId && <span className="chip">{r.modelId}</span>}
            {r.status === 'stopped' && <span className="chip">stopped</span>}
          </span>
          <span
            className={`small proc-line ${r.status === 'failed' ? 'error-text' : 'muted'}${r.status === 'running' ? ' cursor' : ''}`}
            title={r.errorText ?? r.progress ?? undefined}
          >
            {r.status === 'failed'
              ? r.errorText
              : r.status === 'stopped'
                ? 'Stopped by you'
                : r.status === 'pending'
                  ? 'Waiting for a free slot'
                  : r.status === 'running'
                    ? (job?.progress ?? r.progress ?? 'Working')
                    : (r.detail ?? 'Done')}
          </span>
          {hint && <span className="small proc-hint">How to fix: {hint}</span>}
        </span>
        <span className="proc-meta small muted nowrap" title={new Date(r.createdAt).toLocaleString()}>
          {active
            ? took !== null
              ? duration(took)
              : 'queued'
            : `${formatRelative(r.finishedAt ?? r.createdAt)}${took !== null ? ` · ${duration(took)}` : ''}`}
        </span>
        <span className="proc-actions">
          {active && <StopButton job={job} label={r.status === 'pending' ? 'Cancel' : 'Stop'} />}
          {!active && r.status !== 'completed' && r.args && (
            <button className="small-btn" onClick={retry}>
              Retry
            </button>
          )}
        </span>
      </div>
      {open && <LogView id={r.id} active={active} />}
    </div>
  );
}

const LEVEL_LABEL: Record<ProcessLog['level'], string> = { info: 'info', warn: 'warn', error: 'error', agent: 'agent', tool: 'tool' };

/** The process log; polls for new entries while the process is active. */
function LogView({ id, active }: { id: string; active: boolean }) {
  const [entries, setEntries] = useState<ProcessLog[]>([]);
  const last = useRef(0);
  const busy = useRef(false);
  const again = useRef(false);
  const current = useRef(id);
  const box = useRef<HTMLDivElement>(null);
  current.current = id;
  useEffect(() => {
    last.current = 0;
    setEntries([]);
  }, [id]);
  useEffect(() => {
    // One fetch at a time (a request made meanwhile runs right after), appending only entries
    // newer than the last one shown, and only for the process still on screen.
    const fetchMore = async (): Promise<void> => {
      if (busy.current) {
        again.current = true;
        return;
      }
      busy.current = true;
      try {
        const more = (await api.invoke('processes:logs', { id, afterId: last.current })).filter((e) => e.id > last.current);
        if (current.current !== id || !more.length) return;
        last.current = more[more.length - 1]!.id;
        const el = box.current;
        const atBottom = !el || el.scrollHeight - el.scrollTop - el.clientHeight < 40;
        setEntries((e) => [...e, ...more]);
        if (el && atBottom) requestAnimationFrame(() => (el.scrollTop = el.scrollHeight));
      } catch {
        // transient; the next tick retries
      } finally {
        busy.current = false;
        if (again.current) {
          again.current = false;
          void fetchMore();
        }
      }
    };
    void fetchMore();
    // Keep polling while active; the pass when it finishes picks up the outcome lines.
    const t = active ? setInterval(() => void fetchMore(), 1500) : null;
    return () => {
      if (t) clearInterval(t);
    };
  }, [id, active]);
  return (
    <div className="proc-log" ref={box} data-log={id}>
      {entries.length === 0 ? (
        <div className="muted small">No log entries.</div>
      ) : (
        entries.map((e) => (
          <Fragment key={e.id}>
            <span className="log-time">{new Date(e.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</span>
            <span className={`log-level ${e.level}`}>{LEVEL_LABEL[e.level]}</span>
            <span className={`log-text ${e.level}`}>{e.text}</span>
          </Fragment>
        ))
      )}
    </div>
  );
}
