import type { Proposals } from '../autonomy/proposals';
import type { WorktreeAgent } from '../code/worktreeAgent';
import type { GhClient } from '../github/client';
import type { GitHubPrMonitor } from '../github/monitor';
import type { Inbox } from '../inbox/inbox';
import type { NotificationCenter } from '../inbox/notifications';
import { IssueWorker } from '../issues/issueWorker';
import type { Jobs } from '../jobs/jobs';
import type { Core, Ref } from './context';

/**
 * Code work from a GitHub issue: the worker that plans it, implements it and proposes its pull
 * request. Work that was running when Brian last quit is marked as interrupted here.
 */
export function wireIssues(d: {
  core: Core;
  gh: GhClient;
  worktreeAgent: WorktreeAgent;
  jobs: Jobs;
  proposals: Proposals;
  notifier: NotificationCenter;
  inbox: Inbox;
  github: Pick<GitHubPrMonitor, 'poll'>;
  /** The proposals queue is built first and tells the worker when one of its pull requests is decided. */
  issueWorkerRef: Ref<IssueWorker>;
}): IssueWorker {
  const { repos, userDataDir, tracker, push } = d.core;
  const { gh, worktreeAgent, jobs, proposals, notifier, inbox, github, issueWorkerRef } = d;

  const worker = (issueWorkerRef.current = new IssueWorker({
    repos,
    worktree: worktreeAgent,
    gh,
    jobs,
    proposals,
    notifier,
    userDataDir,
    tracker,
    onChanged: () => {
      push.send('issues:changed', undefined);
      inbox.changed(true);
    },
    afterOpen: () => void github.poll({ manual: true }).catch(() => {}),
  }));
  void worker.recover().catch((e) => console.error('issue work: recovery failed', e));

  return worker;
}
