import type { ReactNode } from 'react';
import { errorHint } from '@shared/errorHints';
import { StopButton, useJob } from '../../components/Jobs';
import { useData } from '../../stores/data';
import { duration, useNow } from '../Processes';

/** "Reviewing · 0:42" for a pending or running job (its Stop sits next to the Actions menu). */
export function RunningLine({ jobId, fallback }: { jobId: string; fallback: string }) {
  const job = useJob(jobId);
  const now = useNow(!!job);
  const text = job?.status === 'pending' ? 'Queued' : (job?.progress ?? fallback);
  return (
    <div className="act-line">
      <span className="act-text muted cursor" title={text}>
        {text}
      </span>
      {job?.startedAt && job.status === 'running' && <span className="muted nowrap">{duration(now - job.startedAt)}</span>}
    </div>
  );
}

/** Stop (or Cancel while queued) for one job, on the row's button line. */
export function JobStop({ jobId, what }: { jobId: string; what?: string }) {
  const job = useJob(jobId);
  const verb = job?.status === 'pending' ? 'Cancel' : 'Stop';
  return <StopButton job={job} label={what ? `${verb} ${what}` : verb} />;
}

/** "Review failed · why?" linking to the process log (stopped jobs read as stopped, not failed). */
export function FailedLine({ what, processId, error }: { what: string; processId: string; error: string | null }) {
  const { navigate } = useData('navigate');
  const stopped = error === 'Stopped by you';
  const hint = errorHint(error);
  return (
    <div className="act-line" title={[error, hint && `How to fix: ${hint}`].filter(Boolean).join('\n')}>
      <span className="act-text" style={{ color: stopped ? 'var(--text-muted)' : 'var(--danger)' }}>
        {what} {stopped ? 'stopped' : 'failed'}
      </span>
      <button className="link nowrap" onClick={() => navigate({ view: 'processes', focusId: processId })}>
        {stopped ? 'log' : 'why?'}
      </button>
    </div>
  );
}

export function LinkLine({ children, onClick }: { children: ReactNode; onClick(): void }) {
  return (
    <div className="act-line">
      <button className="link act-text" onClick={onClick}>
        {children}
      </button>
    </div>
  );
}
