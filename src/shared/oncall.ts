/**
 * On-call: OpsGenie alerts, log sources (CloudWatch, New Relic, OpsGenie
 * notes/logs), runbooks and investigations. Shared between main and renderer.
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
  /** When Brian acknowledged it automatically (I was on call). */
  autoAckedAt: number | null;
  /** The incident this alert belongs to (alerts that are the same thing). */
  incidentId: string | null;
}

/** Alerts that are the same thing, investigated once (the first alert's investigation covers them all). */
export interface Incident {
  id: string;
  fingerprint: string;
  title: string;
  status: 'open' | 'resolved' | 'merged';
  mergedInto: string | null;
  priority: AlertPriority;
  alertCount: number;
  firstAlertId: string;
  investigationId: string | null;
  /** Why it wasn't investigated automatically (an alert storm). */
  skippedReason: string | null;
  firstAt: number;
  lastAt: number;
  resolvedAt: number | null;
}

/**
 * What makes alerts "the same thing": the source and the message with numbers, ids, hex, IP
 * addresses and quoted values blanked ("Disk 91% on batch-7" ≈ "Disk 93% on batch-12").
 */
export function alertFingerprint(a: { message: string; source: string | null }): string {
  const msg = a.message
    .toLowerCase()
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, '#')
    .replace(/\b\d{1,3}(\.\d{1,3}){3}(:\d+)?\b/g, '#')
    .replace(/\b(?=[0-9a-f]*\d)[0-9a-f]{6,}\b/g, '#')
    .replace(/(["'`])[^"'`]{1,80}\1/g, '#')
    // Generated names: tokens of 3+ letters and digits with a digit in them (pod suffixes, build ids).
    .replace(/\b(?=[a-z]*\d)[a-z0-9]{3,}\b/g, '#')
    .replace(/\d+(\.\d+)?/g, '#')
    .replace(/#([\s#._:/-]*#)+/g, '#')
    .replace(/\s+/g, ' ')
    .trim();
  return `${(a.source ?? '').toLowerCase().trim()}|${msg}`;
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

export const INVESTIGATION_VERDICTS = ['noise', 'known', 'needs_human', 'unknown'] as const;
export type InvestigationVerdict = (typeof INVESTIGATION_VERDICTS)[number];
export type InvestigationConfidence = 'low' | 'med' | 'high';

export interface Investigation {
  id: string;
  alertId: string;
  runbookId: string | null;
  processId: string | null;
  noteId: string | null;
  status: 'running' | 'done' | 'error' | 'stopped';
  verdict: InvestigationVerdict | null;
  confidence: InvestigationConfidence | null;
  cause: string | null;
  firstAction: string | null;
  acknowledge: boolean | null;
  costUsd: number;
  toolCalls: number;
  accountId: string | null;
  modelId: string | null;
  /** 'agent' (alert.opened), 'manual', or 'update' (re-run on alert.updated). */
  trigger: string;
  errorText: string | null;
  /** AWS environments it couldn't read: their SSO login had expired (log in, then re-investigate). */
  needsLogin: AwsLogin[];
  startedAt: number;
  finishedAt: number | null;
}

/** An AWS environment whose `aws sso login` had expired during an investigation. */
export interface AwsLogin {
  label: string;
  profile: string;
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

/** How Brian reaches the alerts: your Atlassian account (Jira Service Management Operations), or an OpsGenie API key. */
export type OnCallConnection = 'atlassian' | 'opsgenie' | 'rootly';

export interface OnCallSettings {
  enabled: boolean;
  connection: OnCallConnection;
  /** The Atlassian site (e.g. acme.atlassian.net) for the atlassian connection. */
  atlassianSite: string;
  hasAtlassianToken: boolean;
  hasRootlyToken: boolean;
  /** The chosen connection has its credentials (site, email and token; or the read key). */
  connected: boolean;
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
  /** Fixes for real alerts: a powerful model plans, your click opens PRs. */
  fixes: {
    /** Plan a fix by itself after an investigation finds a real problem (needs human or known). */
    auto: boolean;
    /** A Claude Code or Codex subscription account (null = the first Claude Code one). */
    accountId: string | null;
    modelId: string;
  };
  investigate: {
    maxToolCalls: number;
    maxMinutes: number;
    budgetUsd: number;
    /** Alerts with the same fingerprint within this many minutes of the last one are one incident (even if the earlier ones closed). */
    incidentWindowMinutes: number;
    /** How far back the investigator looks for other incidents that may share the root cause. */
    relatedHours: number;
    /** At most this many automatic investigations start in any 5 minutes (alert storms). */
    stormLimit: number;
  };
}

/** OpsGenie has no `responders` search field; `recipients` is the documented one. */
export const DEFAULT_ALERT_QUERY = 'status:open AND (owner:<me> OR recipients:<me>)';
/** Rootly has no search syntax: Brian filters, and "mine" is what notified me. */
export const DEFAULT_ROOTLY_QUERY = 'status:open AND notified:<me>';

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

/** What the alerts live in, by connection (for labels). */
export const ONCALL_SYSTEM_NAME: Record<OnCallConnection, string> = { rootly: 'Rootly', atlassian: 'Jira Service Management', opsgenie: 'OpsGenie' };

export interface OnCallStatus {
  /** The connection in use (labels say Rootly, Jira Service Management or OpsGenie). */
  connection: OnCallConnection;
  onCall: OnCallState;
  /** On-call nav badge: my open alerts that need me (unacked P1–P3, or needs human) plus waiting alert proposals. */
  attention: number;
  opsgenie: { health: SourceHealth; detail: string | null; lastPollAt: number | null; lastPollError: string | null; polling: boolean };
  aws: { label: string; profile: string; health: SourceHealth; detail: string | null }[];
  /** The AWS CLI investigations use first (null version = not found: the SDK tools are used instead). */
  awsCli: { found: boolean; version: string | null };
  newRelic: { health: SourceHealth; detail: string | null };
}

export interface AlertListItem extends Alert {
  incident: Pick<Incident, 'id' | 'title' | 'status' | 'alertCount' | 'firstAlertId' | 'skippedReason' | 'mergedInto'> | null;
  runbook: { id: string; name: string } | null;
  /** The latest fix for its incident: status and how many PRs are open. */
  fix: { id: string; status: AlertFix['status']; prsOpened: number } | null;
  /** Undecided opsgenie.* proposals for this alert (approve them in On-call). */
  proposals: { id: string; taskKind: string; title: string; preview: string; actor: string }[];
  investigation: Pick<Investigation, 'id' | 'alertId' | 'status' | 'verdict' | 'confidence' | 'cause' | 'noteId' | 'finishedAt' | 'needsLogin'> | null;
}

export interface AlertDetail {
  alert: AlertListItem;
  /** Fixes planned for this alert's incident (newest first). */
  fixes: AlertFix[];
  notes: AlertNote[];
  logs: AlertLogEntry[];
  /** Its incident's investigations, newest first; `via` names the alert one ran on when it's another alert of the incident. */
  investigations: (Investigation & { via: string | null })[];
}

export function alertRef(a: Pick<Alert, 'tinyId' | 'id'>): string {
  return a.tinyId ? `#${a.tinyId}` : a.id.slice(0, 8);
}

// ---------------------------------------------------------------- Fixes for real alerts

/** One repo's part of a fix plan (from the planner's `brian-fix` block). */
export interface FixPlanRepo {
  /** owner/name, one of the configured repos. */
  repo: string;
  /** The PR title. */
  title: string;
  /** What to change and why (Markdown); the coding agent follows it. */
  description: string;
  files: string[];
  risk: 'low' | 'med' | 'high';
  /** How to check it (tests to run or add). */
  tests: string;
}

export interface FixPlan {
  fixable: boolean;
  /** One line. */
  summary: string;
  repos: FixPlanRepo[];
}

export interface FixPr {
  repo: string;
  status: 'implementing' | 'committed' | 'opened' | 'failed' | 'no_change';
  branch: string | null;
  url: string | null;
  commit: string | null;
  error: string | null;
  /** The implementation report (brain note). */
  noteId: string | null;
  /** Internal while a commit waits for its PR: the worktree, the clone, the base branch and the checks run. */
  worktree?: string | null;
  repoPath?: string | null;
  base?: string | null;
  checks?: string | null;
}

export interface AlertFix {
  id: string;
  incidentId: string | null;
  alertId: string;
  investigationId: string | null;
  status: 'planning' | 'planned' | 'no_fix' | 'implementing' | 'opened' | 'failed' | 'stopped';
  trigger: 'auto' | 'manual';
  accountId: string | null;
  modelId: string | null;
  /** The plan (brain note, kind fix_plan). */
  noteId: string | null;
  plan: FixPlan | null;
  prs: FixPr[];
  processId: string | null;
  errorText: string | null;
  costUsd: number;
  createdAt: number;
  updatedAt: number;
}

/** Verdicts that mean the alert is real (a fix is worth planning). */
export const REAL_VERDICTS: readonly string[] = ['needs_human', 'known'];
