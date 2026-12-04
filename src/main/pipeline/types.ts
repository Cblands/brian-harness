import type { PipelineRun, PipelineRunState, PipelineStage } from '@shared/pipelines';
import type { PrRow } from '@shared/types';
import type { Notifier, Orchestrator } from '../chat/orchestrator';
import type { Repos } from '../db/repos/index';
import type { EventBus } from '../agents/events';
import type { Jobs } from '../jobs/jobs';
import type { Tracker } from '../metrics/metrics';
import type { Proposals } from '../autonomy/proposals';
import type { WorktreeAgent } from '../code/worktreeAgent';
import type { CommentReviewer } from '../github/commentReviews';
import type { GhClient } from '../github/client';
import type { PrActions } from '../github/prActions';

export interface PipelineEngineDeps {
  repos: Repos;
  gh: Pick<GhClient, 'prDetails' | 'prDiff' | 'prChecks' | 'failedRunLog' | 'unresolvedThreads' | 'cloneRepo'>;
  orchestrator: Pick<Orchestrator, 'send' | 'abort' | 'rankAccounts'>;
  worktree: WorktreeAgent;
  commentReviewer: Pick<CommentReviewer, 'start'>;
  prActions: Pick<PrActions, 'ownPr' | 'headToMerge'>;
  proposals: Pick<Proposals, 'propose' | 'reject'>;
  jobs: Pick<Jobs, 'start' | 'cancel'>;
  notifier: Notifier;
  tracker?: Pick<Tracker, 'track'>;
  bus?: Pick<EventBus, 'on'>;
  userDataDir: string;
  shellPath(): Promise<string>;
  /** Runs, stage runs or their Inbox rows changed. */
  onChanged(): void;
  /** Re-polls GitHub after a push (badges, CI). */
  afterPush?(prId: string): Promise<void>;
  /** How often ci_watch asks GitHub about checks. */
  ciPollMs?: number;
  /** A run ended (done, stopped or failed): the brain notes what was learned. */
  onFinished?(run: PipelineRun): void;
}

/** What a stage hands back to the state machine (`settle` applies it). */
export type Outcome =
  | { type: 'next'; state?: Partial<PipelineRunState> }
  | { type: 'goto'; stage: number; cycle: number; state?: Partial<PipelineRunState> }
  | { type: 'wait'; on: 'stage' | 'gate' | 'proposal'; reason: string; state?: Partial<PipelineRunState> }
  | { type: 'pause'; reason: string; state?: Partial<PipelineRunState> }
  | { type: 'done'; summary: string; converged: boolean }
  | { type: 'stopped'; summary: string };

/** One stage of one run, as its stage function sees it. */
export interface StageCtx {
  run: PipelineRun;
  pr: PrRow;
  stage: PipelineStage;
  index: number;
}
