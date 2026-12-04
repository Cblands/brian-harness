import { Jobs } from '../jobs/jobs';
import type { Core } from './context';

/**
 * The background jobs queue, with the startup recovery that has always surrounded it: PR reviews
 * left running by the last session before the queue exists, child-process records after.
 */
export function wireJobs(d: { core: Core }): Jobs {
  const { repos, push } = d.core;

  repos.prReviews.recoverInterrupted();
  const jobs = new Jobs(repos, () => push.send('jobs:changed', jobs.list()));
  repos.processes.recoverInterrupted();
  repos.processes.prune();

  return jobs;
}
