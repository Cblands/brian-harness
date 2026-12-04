import { z } from 'zod';
import type { AutonomyLevel } from '../autonomy';
import type { ActionProposal, BrainNote, ConflictResolution, PrRow } from '../types';
import { id, modelId } from './common';

export const conflictsRequests = {
  /** Merges the base branch into my PR's branch locally and has a Claude Code agent fix the conflicts. Nothing is pushed. */
  'prs:resolveConflicts': z.object({ prId: z.string().min(1).max(300), accountId: id.nullable(), modelId: modelId.nullable() }),
  'prs:getConflictResolution': z.object({ id }),
  'prs:pushConflictResolution': z.object({ id }),
  'prs:discardConflictResolution': z.object({ id }),
} as const;

export interface ConflictsResponses {
  'prs:resolveConflicts': ConflictResolution;
  'prs:getConflictResolution': {
    run: ConflictResolution;
    pr: PrRow | null;
    note: BrainNote | null;
    autonomy: AutonomyLevel;
    account: string | null;
    proposal: ActionProposal | null;
  };
  'prs:pushConflictResolution': { run: ConflictResolution; proposal: ActionProposal; executed: boolean };
  'prs:discardConflictResolution': ConflictResolution;
}
