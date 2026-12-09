import type { NavTarget } from './nav';

// ---------------------------------------------------------------- Processes (background jobs)

export type JobKind =
  | 'pr_review'
  | 'comment_review'
  | 'comment_actions'
  | 'conflict_resolution'
  | 'proposal'
  | 'agent_run'
  | 'pipeline_stage'
  | 'investigation'
  | 'alert_fix'
  | 'issue_work'
  | 'review_followup'
  | 'brain_backfill'
  | 'brain_digest';
export type ProcessStatus = 'pending' | 'running' | 'completed' | 'failed' | 'stopped';

/** A background process as stored (Processes tab); active ones are also JobInfo. */
export interface ProcessRow {
  id: string;
  kind: JobKind;
  prId: string | null;
  title: string;
  detail: string | null;
  target: NavTarget | null;
  /** What Retry re-runs (kind-specific); null = not retryable from the Processes tab. */
  args: Record<string, unknown> | null;
  status: ProcessStatus;
  progress: string | null;
  errorText: string | null;
  accountId: string | null;
  modelId: string | null;
  createdAt: number;
  startedAt: number | null;
  finishedAt: number | null;
}

export interface ProcessLog {
  id: number;
  at: number;
  level: 'info' | 'warn' | 'error' | 'agent' | 'tool';
  text: string;
}

/** An active (pending or running) process, pushed on `jobs:changed`. */
export interface JobInfo extends ProcessRow {
  status: 'pending' | 'running';
  cancellable: boolean;
  stopping: boolean;
}
