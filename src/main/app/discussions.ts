import type { Orchestrator } from '../chat/orchestrator';
import type { WorktreeAgent } from '../code/worktreeAgent';
import { Discussions } from '../discussions/discussions';
import type { GhClient } from '../github/client';
import type { CommentReviewer } from '../github/commentReviews';
import type { PrReviewer } from '../github/reviews';
import type { ReviewThreads } from '../github/reviewThreads';
import type { Fixer } from '../oncall/fixer';
import type { Investigator } from '../oncall/investigator';
import type { OnCallMonitor } from '../oncall/monitor';
import type { Runbooks } from '../oncall/runbooks';
import { resolveShellPath } from '../platform/shellEnv';
import type { Core, Ref } from './context';

/** Discussions: a chat about one review, comment, alert or fix, with its own checkout; swept hourly. */
export function wireDiscussions(d: {
  core: Core;
  gh: GhClient;
  orchestrator: Orchestrator;
  reviewer: PrReviewer;
  commentReviewer: CommentReviewer;
  reviewThreads: ReviewThreads;
  investigator: Investigator;
  fixerRef: Ref<Fixer>;
  worktreeAgent: WorktreeAgent;
  runbooks: Runbooks;
  onCallMonitor: OnCallMonitor;
  /** Filled here; the repo tools were registered first and find a discussion's checkout through it. */
  discussionsRef: Ref<Discussions>;
}) {
  const { db, repos, userDataDir, push } = d.core;
  const { gh, orchestrator, reviewer, commentReviewer, reviewThreads, investigator, fixerRef, worktreeAgent, runbooks, onCallMonitor, discussionsRef } = d;

  const discussions = (discussionsRef.current = new Discussions({
    db,
    repos,
    orchestrator,
    gh,
    shellPath: resolveShellPath,
    userDataDir,
    reviewer,
    commentReviewer,
    investigator,
    fixer: { candidates: (a) => fixerRef.current?.candidates(a) ?? [] },
    threads: reviewThreads,
    worktree: worktreeAgent,
    runbooks,
    oncallSettings: () => onCallMonitor.settings(),
    onChanged: () => push.send('discussions:changed', undefined),
  }));
  void discussions.removeLeftovers();
  const discussionSweep = setInterval(() => void discussions.sweep(), 3_600_000);

  return { discussions, discussionSweep };
}
