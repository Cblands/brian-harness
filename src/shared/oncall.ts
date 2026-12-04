/**
 * On-call: OpsGenie alerts, log sources (CloudWatch, New Relic, OpsGenie
 * notes/logs) and runbooks. Shared between main and renderer.
 */

export const ALERT_PRIORITIES = ['P1', 'P2', 'P3', 'P4', 'P5'] as const;
export type AlertPriority = (typeof ALERT_PRIORITIES)[number];

export function priorityRank(p: string | null | undefined): number {
  const i = ALERT_PRIORITIES.indexOf((p ?? 'P3') as AlertPriority);
  return i < 0 ? 2 : i;
}

export function isAlertPriority(v: unknown): v is AlertPriority {
  return typeof v === 'string' && (ALERT_PRIORITIES as readonly string[]).includes(v);
}

export interface AlertResponder {
  type: string;
  id?: string | null;
  name?: string | null;
  username?: string | null;
}

/** Which of my queries matched the alert on the last poll (null = none: closed or reassigned). */
export type AlertScope = 'mine' | 'team' | null;

export interface Alert {
  id: string;
  tinyId: string | null;
  alias: string | null;
  message: string;
  description: string | null;
  priority: AlertPriority;
  status: 'open' | 'closed';
  acknowledged: boolean;
  /** Who acknowledged it, when OpsGenie says (report.acknowledgedBy). */
  acknowledgedBy: string | null;
  owner: string | null;
  responders: AlertResponder[];
  tags: string[];
  source: string | null;
  /** The alert's extra properties (OpsGenie "details"). */
  details: Record<string, string>;
  entity: string | null;
  count: number | null;
  createdAt: number;
  updatedAt: number;
  lastSeenAt: number;
  closedAt: number | null;
  scope: AlertScope;
  /** The OpsGenie web link, when the region/account is known. */
  url: string | null;
}

export interface AlertNote {
  alertId: string;
  /** Provider's offset/id for ordering. */
  offset: string;
  owner: string | null;
  note: string;
  createdAt: number;
}

export interface AlertLogEntry {
  alertId: string;
  offset: string;
  owner: string | null;
  log: string;
  type: string | null;
  createdAt: number;
}

export type OpsGenieRegion = 'us' | 'eu';

/** One AWS environment Brian may read logs and metrics from (Settings › On-call › AWS). */
export interface AwsEnv {
  /** What the agent and runbooks call it, e.g. "prod". */
  label: string;
  /** A profile from ~/.aws/config. */
  profile: string;
  region: string;
}

export interface OnCallSettings {
  enabled: boolean;
  /** How Brian knows I'm on call: my OpsGenie schedules, or the manual switch. */
  onCallMode: 'schedule' | 'manual';
  /** The manual "I'm on call" switch (also the fallback when schedules can't be read). */
  manualOnCall: boolean;
  /** Schedules to check by name (empty = every schedule I'm in). */
  schedules: string[];
  region: OpsGenieRegion;
  /** My OpsGenie username (usually the login email): used in the default filter and as the "user" on writes. */
  username: string;
  /** While I'm on call. */
  pollSeconds: number;
  /** While I'm off call: alerts are only kept current (the on-call schedule check itself runs every minute). */
  offCallPollMinutes: number;
  /** Alerts that are mine; `<me>` is replaced by the username. */
  query: string;
  /** Optional: my team's alerts (shown under Team, never in the Inbox). */
  teamQuery: string;
  /** P1/P2 banners even in quiet hours. */
  bannerBypassQuiet: boolean;
  hasReadKey: boolean;
  hasWriteKey: boolean;
  aws: AwsEnv[];
  newRelic: { region: 'us' | 'eu'; accountIds: number[]; hasKey: boolean };
}

/** OpsGenie has no `responders` search field; `recipients` is the documented one. */
export const DEFAULT_ALERT_QUERY = 'status:open AND (owner:<me> OR recipients:<me>)';

export type SourceHealth = 'ok' | 'needs_login' | 'error' | 'not_configured';

export interface OnCallState {
  onCall: boolean;
  /** schedule = from OpsGenie; manual = the switch; fallback = the switch, because schedules couldn't be read. */
  source: 'schedule' | 'manual' | 'fallback';
  /** When the current shift ends (schedule mode, when OpsGenie says). */
  until: number | null;
  schedules: { name: string; onCall: boolean }[];
  detail: string | null;
  checkedAt: number | null;
}

export interface OnCallStatus {
  onCall: OnCallState;
  /** On-call nav badge: my open alerts that need me (unacked P1–P3) plus waiting alert proposals. */
  attention: number;
  opsgenie: { health: SourceHealth; detail: string | null; lastPollAt: number | null; lastPollError: string | null; polling: boolean };
  aws: { label: string; profile: string; health: SourceHealth; detail: string | null }[];
  /** The AWS CLI investigations use first (null version = not found: the SDK tools are used instead). */
  awsCli: { found: boolean; version: string | null };
  newRelic: { health: SourceHealth; detail: string | null };
}

export interface AlertListItem extends Alert {
  runbook: { id: string; name: string } | null;
  /** Undecided opsgenie.* proposals for this alert (approve them in On-call). */
  proposals: { id: string; taskKind: string; title: string; preview: string }[];
}

export interface AlertDetail {
  alert: AlertListItem;
  notes: AlertNote[];
  logs: AlertLogEntry[];
}

export function alertRef(a: Pick<Alert, 'tinyId' | 'id'>): string {
  return a.tinyId ? `#${a.tinyId}` : a.id.slice(0, 8);
}
