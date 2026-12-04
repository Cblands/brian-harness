import type { AutonomyLevel } from '../autonomy';

// ---------------------------------------------------------------- Proposals

export type ProposalStatus = 'proposed' | 'approved' | 'executing' | 'executed' | 'rejected' | 'failed' | 'expired';

export interface ActionProposal {
  id: string;
  taskKind: string;
  integration: string;
  title: string;
  action: unknown;
  previewMd: string;
  sourceKind: string;
  sourceId: string | null;
  agentId: string | null;
  actor: 'user' | 'agent';
  status: ProposalStatus;
  result: unknown;
  errorText: string | null;
  createdAt: number;
  decidedAt: number | null;
  executedAt: number | null;
  expiresAt: number | null;
  /** The level cap it was proposed under (a pipeline stage); approving can't exceed it. */
  cap: AutonomyLevel | null;
}
