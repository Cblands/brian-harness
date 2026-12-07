import type { BrianEvent } from '@shared/agents';
import {
  DEFAULT_ALERT_QUERY,
  DEFAULT_ROOTLY_QUERY,
  alertFingerprint,
  alertRef,
  priorityRank,
  type Alert,
  type AwsEnv,
  type OnCallSettings,
  type OnCallState,
  type OnCallStatus,
} from '@shared/oncall';
import type { NavTarget } from '@shared/types';
import type { Repos } from '../db/repos/index';
import { readJsonSetting } from '../lib/jsonSetting';
import type { Tracker } from '../metrics/metrics';
import type { Monitor } from '../platform/monitors';
import type { KeyedSecrets } from '../providers/secrets';
import { OnCallError, type OnCallProvider, type ProviderAlert } from './providers/types';

export const OPSGENIE_READ_KEY = 'oncall:opsgenie:read';
export const OPSGENIE_WRITE_KEY = 'oncall:opsgenie:write';
export const NEWRELIC_KEY = 'oncall:newrelic';
export const ATLASSIAN_TOKEN_KEY = 'oncall:atlassian:token';
export const ROOTLY_TOKEN_KEY = 'oncall:rootly:token';

function list<T>(repos: Pick<Repos, 'settings'>, key: string, ok: (v: unknown) => v is T): T[] {
  const v = readJsonSetting<unknown>(repos.settings, key, []);
  return Array.isArray(v) ? v.filter(ok) : [];
}

const isEnv = (v: unknown): v is AwsEnv =>
  !!v &&
  typeof v === 'object' &&
  typeof (v as AwsEnv).label === 'string' &&
  typeof (v as AwsEnv).profile === 'string' &&
  typeof (v as AwsEnv).region === 'string';

/** Settings › On-call (the GitHub settings pattern: plain keys in `settings`, secrets apart). */
export function readOnCallSettings(repos: Pick<Repos, 'settings'>, secrets: Pick<KeyedSecrets, 'get'> | null): OnCallSettings {
  const n = (k: string, d: number) => {
    const v = Number(repos.settings.get(k));
    return Number.isFinite(v) && repos.settings.get(k) !== null && repos.settings.get(k) !== '' ? v : d;
  };
  const has = (k: string) => {
    try {
      return !!secrets?.get(k);
    } catch {
      return false;
    }
  };
  // New installs connect with the Atlassian account (OpsGenie's REST API ends 2027-04-05); an
  // install that already has an OpsGenie key keeps it until switched.
  const stored = repos.settings.get('oncall_connection');
  const connection =
    stored === 'opsgenie' || stored === 'atlassian' || stored === 'rootly'
      ? stored
      : has(OPSGENIE_READ_KEY)
        ? 'opsgenie'
        : has(ROOTLY_TOKEN_KEY)
          ? 'rootly'
          : 'atlassian';
  const atlassianSite = repos.settings.get('atlassian_site') ?? '';
  const username = repos.settings.get('opsgenie_username') ?? '';
  return {
    enabled: repos.settings.get('oncall_enabled') !== '0',
    connection,
    atlassianSite,
    hasAtlassianToken: has(ATLASSIAN_TOKEN_KEY),
    hasRootlyToken: has(ROOTLY_TOKEN_KEY),
    connected:
      connection === 'atlassian'
        ? !!atlassianSite && !!username && has(ATLASSIAN_TOKEN_KEY)
        : connection === 'rootly'
          ? has(ROOTLY_TOKEN_KEY)
          : has(OPSGENIE_READ_KEY),
    onCallMode: repos.settings.get('oncall_mode') === 'manual' ? 'manual' : 'schedule',
    manualOnCall: repos.settings.get('oncall_manual') === '1',
    schedules: list(repos, 'oncall_schedules', (v): v is string => typeof v === 'string' && !!v.trim()),
    region: repos.settings.get('opsgenie_region') === 'eu' ? 'eu' : 'us',
    username,
    pollSeconds: n('opsgenie_poll_seconds', 60),
    offCallPollMinutes: n('opsgenie_offcall_poll_minutes', 1440),
    query: repos.settings.get('opsgenie_query') || (connection === 'rootly' ? DEFAULT_ROOTLY_QUERY : DEFAULT_ALERT_QUERY),
    teamQuery: repos.settings.get('opsgenie_team_query') ?? '',
    bannerBypassQuiet: repos.settings.get('oncall_banner_bypass_quiet') !== '0',
    hasReadKey: has(OPSGENIE_READ_KEY),
    hasWriteKey: has(OPSGENIE_WRITE_KEY),
    aws: list(repos, 'oncall_aws_envs', isEnv),
    newRelic: {
      region: repos.settings.get('newrelic_region') === 'eu' ? 'eu' : 'us',
      accountIds: list(repos, 'newrelic_account_ids', (v): v is number => typeof v === 'number' && Number.isInteger(v) && v > 0),
      hasKey: has(NEWRELIC_KEY),
    },
    fixes: {
      auto: repos.settings.get('fixes_auto') !== '0',
      accountId: repos.settings.get('fixes_account_id') || null,
      modelId: repos.settings.get('fixes_model_id') || 'claude-fable-5-1',
    },
    investigate: {
      // Generous by default: a thorough investigation beats a cheap one.
      maxToolCalls: n('investigate_max_tool_calls', 50),
      maxMinutes: n('investigate_max_minutes', 20),
      budgetUsd: n('investigate_budget_usd', 10),
      incidentWindowMinutes: n('incident_window_minutes', 720),
      relatedHours: n('investigate_related_hours', 24),
      stormLimit: n('investigate_storm_limit', 3),
    },
  };
}

export function formatEvery(minutes: number): string {
  return minutes >= 1440 && minutes % 1440 === 0
    ? minutes === 1440
      ? 'day'
      : `${minutes / 1440} days`
    : minutes >= 60 && minutes % 60 === 0
      ? minutes === 60
        ? 'hour'
        : `${minutes / 60} hours`
      : `${minutes} min`;
}

/** `<me>` in a query becomes the OpsGenie username (quoted when it needs to be). */
/** Who `<me>` is in queries: the username, or (Rootly: the API key says who) "me". */
export function meOf(s: Pick<OnCallSettings, 'connection' | 'username'>): string {
  return s.username || (s.connection === 'rootly' ? 'me' : '');
}

export function resolveQuery(query: string, username: string): string {
  // Quoted, with the quote and the backslash escaped: a name cannot end its own quotes and add terms to the query.
  const me = /^[\w.@+-]+$/.test(username) ? username : `"${username.replace(/[\\"]/g, '\\$&')}"`;
  return query.replace(/<me>/g, me);
}

/** Inbox tier for an alert row: unacknowledged P1–P3 need me; P4–P5 and acknowledged ones are activity. */
export function alertTier(a: Pick<Alert, 'priority' | 'acknowledged'>): 'attention' | 'activity' {
  return priorityRank(a.priority) <= 2 && !a.acknowledged ? 'attention' : 'activity';
}

export type AlertEventKind = 'alert.opened' | 'alert.updated' | 'alert.acked' | 'alert.closed' | 'alert.escalated';

/** An alert change as a bus event (agents subscribe; the investigator listens for alert.opened). */
export function alertBusEvent(
  kind: AlertEventKind,
  a: Alert,
  extra: { previousPriority?: Alert['priority']; marker?: string } = {},
  at = Date.now(),
): BrianEvent {
  const verb = {
    'alert.opened': 'Opened',
    'alert.updated': 'Updated',
    'alert.acked': 'Acknowledged',
    'alert.closed': 'Closed',
    'alert.escalated': 'Escalated',
  }[kind];
  return {
    name: kind,
    at,
    key: `${a.id}|${kind}|${extra.marker ?? ''}`,
    title: `${verb}: ${a.priority} ${alertRef(a)} ${a.message}`,
    payload: {
      alertId: a.id,
      incidentId: a.incidentId ?? undefined,
      tinyId: a.tinyId,
      alias: a.alias,
      priority: a.priority,
      ...(extra.previousPriority ? { previousPriority: extra.previousPriority } : {}),
      tags: a.tags,
      source: a.source,
      acknowledgedBy: a.acknowledgedBy,
      url: a.url ?? undefined,
      detail: a.description ? a.description.slice(0, 500) : undefined,
    },
  };
}

export interface OnCallMonitorDeps {
  repos: Repos;
  secrets: Pick<KeyedSecrets, 'get'>;
  /** The provider for the chosen connection (null when it isn't set up); `write` may use other credentials. */
  provider(settings: OnCallSettings, purpose: 'read' | 'write'): OnCallProvider | null;
  tracker?: Pick<Tracker, 'track'>;
  /** A native banner; `bypassQuiet` for P1/P2 when the setting allows. */
  banner(n: { title: string; body: string; target: NavTarget; bypassQuiet: boolean }): void;
  onEvent(e: BrianEvent): void;
  /** I came on call or went off call (the poll interval changes). */
  onOnCallChanged?(onCall: boolean): void;
  /** After every successful poll (auto-ack runs here, before any investigation). */
  afterPoll?(): void;
  /** Alerts or their Inbox rows changed. */
  onChanged(): void;
  /** A poll ended and no alert changed: only `status()` is new. */
  onPolled?(): void;
  now?(): number;
}

/**
 * Polls OpsGenie: open alerts matching my query (and my team's, when
 * set), detail + notes + logs for new or changed ones, events for agents, and the alert rows
 * of the Inbox. The first poll after setup only records what is open (no events, no banners).
 * Throttling (429 / X-RateLimit-State: THROTTLED) backs the poll off.
 */
export class OnCallMonitor implements Monitor {
  readonly id = 'opsgenie';
  private backoffUntil = 0;
  private current: Promise<void> | null = null;
  state: OnCallStatus['opsgenie'] = { health: 'not_configured', detail: null, lastPollAt: null, lastPollError: null, polling: false };
  /** Am I on call? Alerts are only acted on (events, banners, investigations, auto-ack) while I am. */
  onCall: OnCallState = { onCall: false, source: 'manual', until: null, schedules: [], detail: 'Not checked yet', checkedAt: null };

  constructor(private readonly deps: OnCallMonitorDeps) {}

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  settings(): OnCallSettings {
    return readOnCallSettings(this.deps.repos, this.deps.secrets);
  }

  /** A provider for reads (null when not connected). */
  reader(): OnCallProvider | null {
    const s = this.settings();
    return s.connected ? this.deps.provider(s, 'read') : null;
  }

  /** Runs the query once without storing anything ("Test query" in Settings). */
  async testQuery(query: string, teamQuery = false): Promise<{ count: number; sample: string[] }> {
    const s = this.settings();
    const p = this.reader();
    if (!p)
      throw new Error(
        s.connection === 'atlassian'
          ? 'Connect your Atlassian account first: site, email and API token (Settings › On-call)'
          : 'Add the OpsGenie API key first (Settings › On-call)',
      );
    if (!teamQuery && /<me>/.test(query) && !meOf(s)) throw new Error('Set your OpsGenie username first: the query uses <me>');
    const alerts = await p.listOpenAlerts(resolveQuery(query, meOf(s)));
    return { count: alerts.length, sample: alerts.slice(0, 5).map((a) => `${a.priority} ${a.tinyId ? `#${a.tinyId} ` : ''}${a.message}`) };
  }

  /** When alerts were last fetched (off call they're fetched rarely; the on-call check runs every tick). */
  private lastAlertsAt = 0;

  /** `force`: fetch alerts even off call (Poll now). */
  poll(force = false): Promise<void> {
    if (this.current) return this.current;
    this.state = { ...this.state, polling: true };
    this.current = this.pollOnce(force)
      .catch((e: unknown) => {
        this.state = { ...this.state, lastPollAt: this.now(), lastPollError: e instanceof Error ? e.message : String(e), health: 'error' };
      })
      .finally(() => {
        this.current = null;
        this.state = { ...this.state, polling: false };
        this.announce();
      });
    return this.current;
  }

  private lastShown: string | null = null;
  /** Counts what a poll wrote outside the alert rows: details, notes, logs, incidents, events. */
  private wrote = 0;
  /** Alerts whose detail could not be read on the last try. The list no longer says they changed, so they are asked again. */
  private readonly detailFailed = new Set<string>();

  /**
   * Tells the windows a poll ended. Most polls find the alerts as they were, and the windows
   * answer `onChanged` by loading the alerts, the Inbox and the metrics again, so that is sent
   * only when what a poll stored differs from what was last announced. Otherwise `onPolled` says
   * that only the status moved (when the last poll was, and how it went).
   */
  private announce(): void {
    const alerts = this.deps.repos.alerts.listRecent(this.now()).map((a) => ({ ...a, lastSeenAt: 0 }));
    const shown = JSON.stringify([alerts, this.onCall.onCall, this.wrote]);
    if (shown === this.lastShown) {
      this.deps.onPolled?.();
      return;
    }
    this.lastShown = shown;
    this.deps.onChanged();
  }

  private async pollOnce(force: boolean): Promise<void> {
    const { repos } = this.deps;
    const s = this.settings();
    if (!s.enabled || !s.connected) {
      this.state = {
        ...this.state,
        health: 'not_configured',
        detail: !s.enabled
          ? 'Turned off'
          : s.connection === 'atlassian'
            ? 'Not connected: add your Atlassian site, email and API token'
            : 'No OpsGenie API key',
      };
      return;
    }
    if (/<me>/.test(s.query) && !meOf(s)) {
      this.state = { ...this.state, health: 'error', detail: 'Set your OpsGenie username (the query uses <me>)' };
      return;
    }
    if (this.now() < this.backoffUntil) return;
    const provider = this.reader()!;
    await provider.prepare?.();
    repos.alerts.setUrlBuilder((a) => provider.alertUrl(a.id));
    const wasOnCall = this.onCall.onCall;
    await this.checkOnCall(provider, s);
    // Coming on call: my open, unacknowledged alerts are new to me (events, banners, auto-ack).
    const startedShift = !wasOnCall && this.onCall.onCall;
    if (wasOnCall !== this.onCall.onCall) this.deps.onOnCallChanged?.(this.onCall.onCall);
    // Off call, alerts are only fetched every offCallPollMinutes (Brian doesn't act on them anyway).
    const offMs = s.offCallPollMinutes * 60_000;
    if (!this.onCall.onCall && !force && this.lastAlertsAt && this.now() - this.lastAlertsAt < offMs) {
      this.state = {
        ...this.state,
        health: 'ok',
        detail: `Off call: alerts are checked every ${formatEvery(s.offCallPollMinutes)}`,
        lastPollAt: this.now(),
        lastPollError: null,
      };
      return;
    }

    let mine: ProviderAlert[];
    let team: ProviderAlert[] = [];
    try {
      mine = await provider.listOpenAlerts(resolveQuery(s.query, meOf(s)));
      if (s.teamQuery.trim()) team = await provider.listOpenAlerts(resolveQuery(s.teamQuery, meOf(s)));
    } catch (e) {
      this.failed(e);
      return;
    }

    this.lastAlertsAt = this.now();
    const baselineAt = Number(repos.settings.get('opsgenie_baseline_at') || 0) || null;
    const now = this.now();
    const seen = { mine: new Set<string>(), team: new Set<string>() };
    const events: BrianEvent[] = [];
    let pollError: string | null = null;

    const all = new Map<string, { a: ProviderAlert; scope: 'mine' | 'team' }>();
    for (const a of team) all.set(a.id, { a, scope: 'team' });
    for (const a of mine) all.set(a.id, { a, scope: 'mine' });

    for (const { a, scope } of all.values()) {
      seen[scope].add(a.id);
      const prev = repos.alerts.get(a.id);
      repos.alerts.upsert({ ...a, scope }, now);
      // Same thing as an open incident (same fingerprint, recent)? Join it; else start one.
      if (scope === 'mine' && !prev?.incidentId && a.status === 'open')
        repos.incidents.assign(a, alertFingerprint(a), s.investigate.incidentWindowMinutes * 60_000, now);
      const changed = !prev || a.updatedAt > prev.updatedAt || prev.status !== a.status || !repos.alerts.detailAt(a.id) || this.detailFailed.has(a.id);
      // Events first, so a failed or throttled detail fetch can't lose one.
      this.diff(startedShift && prev && !a.acknowledged ? { ...prev, scope: null } : prev, repos.alerts.get(a.id)!, now, baselineAt, s, events);
      if (changed) {
        try {
          await this.fetchDetail(provider, a.id);
        } catch (e) {
          if (e instanceof OnCallError && e.kind === 'throttled') {
            // Keep what this poll already learned (and its events), and back off.
            this.failed(e);
            for (const ev of events) this.deps.onEvent(ev);
            return;
          }
          pollError ??= `Detail for ${a.tinyId ?? a.id} failed: ${e instanceof Error ? e.message : String(e)}`;
        }
      }
    }

    // Open alerts that dropped out of a query: closed, or no longer mine/my team's.
    for (const scope of ['mine', 'team'] as const) {
      for (const gone of repos.alerts.missing(scope, new Set([...seen.mine, ...seen.team]))) {
        try {
          const d = await provider.getAlert(gone.id);
          if (!d || d.alert.status === 'closed') {
            if (d) repos.alerts.upsert({ ...d.alert, scope: gone.scope }, now);
            this.closed(repos.alerts.get(gone.id)!, now, events, baselineAt);
          } else {
            repos.alerts.upsert({ ...d.alert, scope: null }, now);
          }
        } catch (e) {
          if (e instanceof OnCallError && e.kind === 'not_found') {
            this.closed(gone, now, events, baselineAt);
            continue;
          }
          pollError ??= `Check on ${gone.tinyId ?? gone.id} failed: ${e instanceof Error ? e.message : String(e)}`;
        }
      }
    }

    this.wrote += repos.incidents.resolveClosed(now) + events.length;
    if (!baselineAt) repos.settings.set('opsgenie_baseline_at', String(now));
    this.state = {
      ...this.state,
      health: 'ok',
      detail: `${seen.mine.size} open alert${seen.mine.size === 1 ? '' : 's'} of mine`,
      lastPollAt: now,
      lastPollError: pollError,
    };
    // Acknowledge first: an unacknowledged alert escalates after 5 minutes; investigations can wait.
    this.deps.afterPoll?.();
    for (const e of events) this.deps.onEvent(e);
  }

  private async fetchDetail(provider: OnCallProvider, id: string): Promise<void> {
    const { repos } = this.deps;
    // Read all three, then store all three: a read that fails part-way leaves the alert as it was, to be read again.
    this.detailFailed.add(id);
    const d = await provider.getAlert(id);
    if (d) {
      const notes = await provider.getNotes(id);
      const logs = await provider.getLogs(id);
      repos.alerts.setDetail(id, { description: d.description, details: d.details, entity: d.entity, acknowledgedBy: d.acknowledgedBy }, this.now());
      repos.alertNotes.replace(id, notes);
      repos.alertLogs.replace(id, logs);
      this.wrote++;
    }
    this.detailFailed.delete(id);
  }

  /** Re-reads one alert now (after a write from Brian): state, notes, logs, and its events. */
  async refresh(id: string): Promise<void> {
    const { repos } = this.deps;
    const provider = this.reader();
    const prev = repos.alerts.get(id);
    if (!provider || !prev) return;
    const d = await provider.getAlert(id);
    const now = this.now();
    if (d) {
      repos.alerts.upsert({ ...d.alert, scope: prev.scope }, now);
      await this.fetchDetail(provider, id);
    }
    const events: BrianEvent[] = [];
    const baselineAt = Number(repos.settings.get('opsgenie_baseline_at') || 0) || null;
    if (!d) this.closed(prev, now, events, baselineAt);
    else this.diff(prev, repos.alerts.get(id)!, now, baselineAt, this.settings(), events);
    this.deps.onChanged();
    for (const e of events) this.deps.onEvent(e);
  }

  /** What changed between Brian's last copy of an alert and now → bus events, metrics, banners. */
  private diff(prev: Alert | null, cur: Alert, now: number, baselineAt: number | null, s: OnCallSettings, events: BrianEvent[]): void {
    if (cur.status === 'closed') {
      if (prev && prev.status === 'open') this.closed(cur, now, events, baselineAt);
      return;
    }
    // Off call: alerts are kept up to date, but nothing acts on them.
    if (!baselineAt || cur.scope !== 'mine' || !this.onCall.onCall) return;
    if (!prev || prev.scope !== 'mine' || prev.status === 'closed') {
      events.push(alertBusEvent('alert.opened', cur, { marker: String(cur.createdAt) }, now));
      this.flag(cur, s);
    } else if (priorityRank(cur.priority) < priorityRank(prev.priority)) {
      events.push(alertBusEvent('alert.escalated', cur, { previousPriority: prev.priority, marker: cur.priority }, now));
      this.flag(cur, s);
    } else if (cur.acknowledged && !prev.acknowledged) {
      events.push(alertBusEvent('alert.acked', cur, { marker: String(cur.updatedAt) }, now));
    } else if (cur.updatedAt > prev.updatedAt) {
      events.push(alertBusEvent('alert.updated', cur, { marker: String(cur.updatedAt) }, now));
    }
  }

  private closed(a: Alert, now: number, events: BrianEvent[], baselineAt: number | null): void {
    const { repos } = this.deps;
    repos.alerts.markClosed(a.id, now);
    if (baselineAt && a.scope === 'mine' && this.onCall.onCall) events.push(alertBusEvent('alert.closed', { ...a, status: 'closed' }, {}, now));
  }

  /** Schedule mode asks OpsGenie; manual mode (or a schedule error) uses the switch. */
  async checkOnCall(provider: OnCallProvider, s: OnCallSettings): Promise<OnCallState> {
    const at = this.now();
    if (s.onCallMode === 'manual') {
      this.onCall = { onCall: s.manualOnCall, source: 'manual', until: null, schedules: [], detail: null, checkedAt: at };
      return this.onCall;
    }
    try {
      if (!provider.onCall) throw new Error('This on-call provider has no schedules');
      if (!meOf(s)) throw new Error(s.connection === 'atlassian' ? 'Set your Atlassian email' : 'Set your OpsGenie username');
      const r = await provider.onCall(meOf(s), s.schedules);
      this.onCall = {
        onCall: r.onCall,
        source: 'schedule',
        until: r.until,
        schedules: r.schedules.map((x) => ({ name: x.name, onCall: x.onCall })),
        detail: r.schedules.length
          ? null
          : s.connection === 'rootly'
            ? 'No on-call shift for you in the next week'
            : s.connection === 'atlassian'
              ? 'You are in no schedule rotation (name your schedules if you are on one through a team)'
              : 'You are in no OpsGenie schedule',
        checkedAt: at,
      };
    } catch (e) {
      const err = e instanceof OnCallError ? e : null;
      const why =
        err?.kind === 'auth'
          ? s.connection === 'rootly'
            ? `Rootly refused the on-call lookup (${err.message})`
            : s.connection === 'atlassian'
              ? `Your Atlassian account can't read the schedules (${err.message})`
              : "The OpsGenie key can't read schedules (it needs configuration access)"
          : e instanceof Error
            ? e.message
            : String(e);
      // Keep the last schedule answer through a brief outage; otherwise use the switch.
      const recent = this.onCall.source === 'schedule' && this.onCall.checkedAt !== null && at - this.onCall.checkedAt < 10 * 60_000;
      this.onCall = recent
        ? { ...this.onCall, detail: `${why}; using the last answer` }
        : { onCall: s.manualOnCall, source: 'fallback', until: null, schedules: [], detail: `${why}; using the manual switch`, checkedAt: at };
    }
    return this.onCall;
  }

  /** A new (or escalated) alert of mine: metrics and, for attention P1/P2, a banner. */
  private flag(a: Alert, s: OnCallSettings): void {
    const tier = alertTier(a);
    this.deps.tracker?.track('alert_flagged', { refKind: 'alert', refId: a.id, meta: { priority: a.priority, tier, alias: a.alias } });
    if (tier === 'attention') {
      this.deps.banner({
        title: `${a.priority} alert ${alertRef(a)}`,
        body: a.message,
        target: { view: 'oncall', alertId: a.id },
        bypassQuiet: s.bannerBypassQuiet && priorityRank(a.priority) <= 1,
      });
    }
  }

  private failed(e: unknown): void {
    const err = e instanceof OnCallError ? e : null;
    const msg = e instanceof Error ? e.message : String(e);
    if (err?.kind === 'throttled') this.backoffUntil = this.now() + (err.retryAfterMs ?? 60_000);
    this.state = {
      ...this.state,
      health: err?.kind === 'auth' ? 'needs_login' : 'error',
      detail: err?.kind === 'auth' ? 'OpsGenie refused the API key' : err?.kind === 'throttled' ? 'Throttled by OpsGenie; backing off' : msg,
      lastPollAt: this.now(),
      lastPollError: msg,
    };
  }
}
