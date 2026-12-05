import { useState } from 'react';
import type { JobInfo } from '@shared/types';
import { api } from '../api';
import { useData, useDataSelector } from '../stores/data';

export function useJob(id: string | null | undefined): JobInfo | null {
  return useDataSelector((s) => (id ? (s.jobs.find((j) => j.id === id) ?? null) : null));
}

/** The job posting a comment review's actions, if one is in flight. */
export function useActionsJob(commentReviewId: string | null | undefined): JobInfo | null {
  return useDataSelector((s) =>
    commentReviewId ? (s.jobs.find((j) => j.kind === 'comment_actions' && j.id.startsWith(`${commentReviewId}:actions`)) ?? null) : null,
  );
}

/** Stops a running background job (review, comment actions, conflict resolution). */
export function StopButton({ job, label = 'Stop' }: { job: JobInfo | null; label?: string }) {
  const { showError } = useData('showError');
  const [busy, setBusy] = useState(false);
  if (!job || !job.cancellable) return null;
  return (
    <button
      className="stop"
      disabled={busy || job.stopping}
      title={`Stop: ${job.title}`}
      onClick={() => {
        setBusy(true);
        api
          .invoke('jobs:cancel', { id: job.id })
          .catch(showError)
          .finally(() => setBusy(false));
      }}
    >
      {job.stopping ? 'Stopping…' : label}
    </button>
  );
}
