import type { AlertInput } from '../../db/repos/oncall';
import type { AlertLogEntry, AlertNote } from '@shared/oncall';

/** An alert as a list call returns it (no description or details). */
export type ProviderAlert = Omit<AlertInput, 'scope'>;

export interface ProviderAlertDetail {
  alert: ProviderAlert;
  description: string | null;
  details: Record<string, string>;
  entity: string | null;
  acknowledgedBy: string | null;
}

/** A write the provider accepted; `done` once it has been processed (OpsGenie writes are asynchronous). */
export interface WriteResult {
  requestId: string | null;
  done: boolean;
  detail: string | null;
}

/**
 * The on-call system behind Brian. OpsGenie today; Jira Service
 * Management Operations replaces its REST API (end of support 2027-04-05), and that swap
 * should be one new implementation of this interface.
 */
export interface OnCallProvider {
  readonly id: string;
  /** Open alerts matching a provider query, newest first. */
  listOpenAlerts(query: string, signal?: AbortSignal): Promise<ProviderAlert[]>;
  getAlert(id: string, signal?: AbortSignal): Promise<ProviderAlertDetail | null>;
  getNotes(id: string, signal?: AbortSignal): Promise<Omit<AlertNote, 'alertId'>[]>;
  getLogs(id: string, signal?: AbortSignal): Promise<Omit<AlertLogEntry, 'alertId'>[]>;
  ack(id: string, opts: { user: string; note?: string }, signal?: AbortSignal): Promise<WriteResult>;
  addNote(id: string, opts: { user: string; note: string }, signal?: AbortSignal): Promise<WriteResult>;
  close(id: string, opts: { user: string; note?: string }, signal?: AbortSignal): Promise<WriteResult>;
  /** The web link for an alert (none when unknown). */
  alertUrl(id: string): string | null;
  /** Optional one-time setup before a poll (e.g. learning the account name for links). */
  prepare?(signal?: AbortSignal): Promise<void>;
  /**
   * Whether `username` is on call right now, from the on-call schedules: the user's own schedules,
   * or the named ones. `until` is when the current shift ends, when the schedule says.
   */
  onCall?(username: string, scheduleNames: string[], signal?: AbortSignal): Promise<OnCallCheck>;
}

export interface OnCallCheck {
  onCall: boolean;
  until: number | null;
  /** Every schedule looked at, and whether the user is on call in it. */
  schedules: { id: string; name: string; onCall: boolean }[];
}

/** A provider call failed. `kind` drives what the UI says and whether a poll backs off. */
export class OnCallError extends Error {
  constructor(
    readonly kind: 'auth' | 'throttled' | 'not_found' | 'bad_request' | 'network' | 'other',
    message: string,
    readonly retryAfterMs: number | null = null,
  ) {
    super(message);
  }
}
