import { Proposals } from '../autonomy/proposals';
import type { Inbox } from '../inbox/inbox';
import type { NotificationCenter } from '../inbox/notifications';
import type { IssueWorker } from '../issues/issueWorker';
import type { Jobs } from '../jobs/jobs';
import type { PipelineEngine } from '../pipeline/engine';
import type { Confirm } from '../platform/confirm';
import type { Core, Ref } from './context';

/**
 * The proposals queue every write goes through (the autonomy dial decides what runs by itself).
 * The executors are registered by the features that own them (wireGitHubWrites, wireOnCall, wireIssues).
 */
export function wireProposals(d: {
  core: Core;
  jobs: Jobs;
  notifier: NotificationCenter;
  inbox: Inbox;
  /** The inbox and proposals need each other (rows list proposals; proposals recount the inbox). */
  proposalsRef: Ref<Proposals>;
  /** Pipelines need the proposals queue, and proposals tell pipelines when a push is decided. */
  pipelineRef: Ref<PipelineEngine>;
  /** Issue work is told when the pull request it proposed is decided. */
  issueWorkerRef: Ref<IssueWorker>;
  /** The main-process dialog in which the user approves a write. */
  confirm: Confirm;
}): Proposals {
  const { repos, tracker, push, changed } = d.core;
  const { jobs, notifier, inbox, proposalsRef, pipelineRef, issueWorkerRef } = d;

  repos.proposals.recoverInterrupted();
  const proposals = (proposalsRef.current = new Proposals({
    repos,
    jobs,
    tracker,
    notifier,
    onChanged: () => {
      inbox.changed(true);
      changed('prs');
      // Alert proposals live in On-call.
      push.send('oncall:changed', undefined);
    },
    onDecided: (p) => {
      pipelineRef.current?.onProposalDecided(p);
      void issueWorkerRef.current?.onProposalDecided(p).catch((e) => console.error('issue work: clean-up after a decided proposal failed', e));
    },
    confirm: d.confirm,
  }));

  return proposals;
}

/** Expires overdue proposals now and every hour. */
export function scheduleProposalExpiry(d: { proposals: Proposals }) {
  const { proposals } = d;

  proposals.expire();
  const expiryTimer = setInterval(() => proposals.expire(), 3_600_000);

  return expiryTimer;
}
