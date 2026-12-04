import type { JobKind, NavTarget, PrRow } from '@shared/types';
import type { JobHandle, Jobs } from '../jobs/jobs';

/**
 * How a PR job (review, comment review, conflict resolution) starts once its row exists: the
 * new row is announced, its process starts, `run` works under it, a throw becomes the row's
 * error state (`failed`), and the process ends with the row's error. Returns the settled row.
 */
export function startPrJob<R extends { status: string; errorText: string | null }>(
  deps: { jobs: Pick<Jobs, 'start'>; onChanged(): void },
  pr: Pick<PrRow, 'id' | 'repo' | 'number' | 'title'>,
  o: {
    /** The row's id, also the process id. */
    id: string;
    kind: JobKind;
    /** What the process is called, before the PR: "Review" gives "Review owner/repo#12". */
    title: string;
    target: NavTarget;
    /** What Retry in Processes re-runs. */
    args: Record<string, unknown>;
    accountId: string | null;
    modelId: string | null;
    run(job: JobHandle): Promise<R>;
    /** The row after `run` threw: stored with status 'error' and the message. */
    failed(e: unknown): R | Promise<R>;
  },
): Promise<R> {
  deps.onChanged();
  const job = deps.jobs.start({
    id: o.id,
    kind: o.kind,
    prId: pr.id,
    title: `${o.title} ${pr.repo}#${pr.number}`,
    detail: pr.title,
    target: o.target,
    args: o.args,
    accountId: o.accountId,
    modelId: o.modelId,
  });
  const done = o.run(job).then((r) => r, o.failed);
  void done.then((r) => {
    job.end({ error: r.status === 'error' ? r.errorText : null });
    deps.onChanged();
  });
  return done;
}
