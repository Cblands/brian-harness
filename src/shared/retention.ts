/** How long history is kept when nothing was chosen. */
export const HISTORY_DAYS_DEFAULT = 365;
/** The shortest period that can be chosen; 0 keeps everything. */
export const HISTORY_DAYS_MIN = 30;
/** The choices Settings › General offers (0: keep everything). */
export const HISTORY_DAYS_OPTIONS = [90, 365, 730, 0] as const;

/** The period a stored `history_days` value stands for. One that makes no sense counts as the default. */
export function historyDays(stored: string | null): number {
  const days = stored === null || stored === '' ? HISTORY_DAYS_DEFAULT : Number(stored);
  return Number.isInteger(days) && (days === 0 || days >= HISTORY_DAYS_MIN) ? days : HISTORY_DAYS_DEFAULT;
}

/** What one clean-up deleted, in rows. */
export interface RetentionCounts {
  events: number;
  usage: number;
  agentRuns: number;
  pipelineRuns: number;
}

export interface RetentionInfo {
  /** History older than this many days is deleted; 0 keeps everything. */
  days: number;
  /** When the last clean-up ran in this session, and how many rows it deleted. */
  lastRunAt: number | null;
  lastDeleted: number | null;
}

export function historyLabel(days: number): string {
  if (days === 0) return 'Forever';
  if (days % 365 === 0) return days === 365 ? '1 year' : `${days / 365} years`;
  return `${days} days`;
}
