export type ConflictStatus = 'running' | 'ready' | 'clean' | 'pushed' | 'discarded' | 'error';

export interface ConflictResolution {
  id: string;
  prId: string;
  headRef: string;
  baseRef: string;
  headSha: string | null;
  repoPath: string | null;
  worktreePath: string | null;
  noteId: string | null;
  accountId: string | null;
  modelId: string | null;
  /** ready = resolved and committed locally, waiting for Push; clean = merged without conflicts. */
  status: ConflictStatus;
  errorText: string | null;
  /** Files that had conflicts. */
  files: string[];
  /** Latest step while running (cloning, merging, agent working…). */
  progress: string | null;
  createdAt: number;
  finishedAt: number | null;
  pushedAt: number | null;
}
