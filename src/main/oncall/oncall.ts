import {
  alertRef,
  type Alert,
  type AlertDetail,
  type AlertListItem,
  type Incident,
  type Investigation,
  type OnCallSettings,
  type OnCallStatus,
} from '@shared/oncall';
import type { InvokeRequest } from '@shared/ipc';
import type { Repos } from '../db/repos/index';
import type { KeyedSecrets } from '../providers/secrets';
import type { OnCallMonitor } from './monitor';
import { ATLASSIAN_TOKEN_KEY, ROOTLY_TOKEN_KEY, NEWRELIC_KEY, OPSGENIE_READ_KEY, OPSGENIE_WRITE_KEY, alertTier, readOnCallSettings } from './monitor';
import { normalizeSite } from './providers/jsm';

/** Health of the other sources (AWS envs, New Relic). */
export interface LogSourceHealth {
  aws(): OnCallStatus['aws'];
  awsCli(): OnCallStatus['awsCli'];
  newRelic(): OnCallStatus['newRelic'];
}

/** Which runbook an alert would use. */
export interface AlertDecorations {
  runbookFor(alertId: string): { id: string; name: string } | null;
}

const SECRET_KEYS = {
  opsgenie_read: OPSGENIE_READ_KEY,
  opsgenie_write: OPSGENIE_WRITE_KEY,
  atlassian_token: ATLASSIAN_TOKEN_KEY,
  rootly_token: ROOTLY_TOKEN_KEY,
  newrelic: NEWRELIC_KEY,
} as const;

/**
 * Settings › On-call and the On-call view's data: settings in `settings`,
 * keys encrypted with the Keychain, the OpsGenie monitor, and per-alert decorations.
 */
export class OnCall {
  logSources: LogSourceHealth | null = null;
  decorations: AlertDecorations | null = null;

  constructor(
    private readonly deps: {
      repos: Repos;
      secrets: KeyedSecrets;
      monitor: OnCallMonitor;
      /** Re-arms the poll after the interval changed. */
      reschedule(): void;
      onChanged(): void;
    },
  ) {}

  settings(): OnCallSettings {
    return readOnCallSettings(this.deps.repos, this.deps.secrets);
  }

  setSettings(p: NonNullable<InvokeRequest<'oncall:setSettings'>>): OnCallSettings {
    const { settings } = this.deps.repos;
    const set = (k: string, v: string) => settings.set(k, v);
    if (p.enabled !== undefined) set('oncall_enabled', p.enabled ? '1' : '0');
    if (p.connection !== undefined) {
      // Under Rootly, "mine" drives auto-ack: a filter that names neither me nor a team would match
      // every open alert in the organization, so it goes back to the default (what notified me).
      const q = settings.get('opsgenie_query') ?? '';
      if (p.connection === 'rootly' && p.query === undefined && q && !/\b(notified|owner|recipients|responders|teams?|groups)\s*:/i.test(q))
        set('opsgenie_query', '');
      set('oncall_connection', p.connection);
    }
    if (p.atlassianSite !== undefined) {
      const site = p.atlassianSite.trim() ? normalizeSite(p.atlassianSite) : '';
      if (site === null) throw new Error('The Atlassian site is a host like your-company.atlassian.net');
      set('atlassian_site', site);
    }
    if (p.onCallMode !== undefined) set('oncall_mode', p.onCallMode);
    if (p.manualOnCall !== undefined) set('oncall_manual', p.manualOnCall ? '1' : '0');
    if (p.schedules !== undefined) set('oncall_schedules', JSON.stringify(p.schedules.map((x) => x.trim()).filter(Boolean)));
    if (p.region !== undefined) set('opsgenie_region', p.region);
    if (p.username !== undefined) set('opsgenie_username', p.username.trim());
    if (p.pollSeconds !== undefined) set('opsgenie_poll_seconds', String(p.pollSeconds));
    if (p.offCallPollMinutes !== undefined) set('opsgenie_offcall_poll_minutes', String(p.offCallPollMinutes));
    if (p.query !== undefined) set('opsgenie_query', p.query.trim());
    if (p.teamQuery !== undefined) set('opsgenie_team_query', p.teamQuery.trim());
    if (p.bannerBypassQuiet !== undefined) set('oncall_banner_bypass_quiet', p.bannerBypassQuiet ? '1' : '0');
    if (p.aws !== undefined) {
      const labels = p.aws.map((e) => e.label.toLowerCase());
      if (new Set(labels).size !== labels.length) throw new Error('Each AWS environment needs its own label');
      set('oncall_aws_envs', JSON.stringify(p.aws));
    }
    if (p.newRelic !== undefined) {
      set('newrelic_region', p.newRelic.region);
      set('newrelic_account_ids', JSON.stringify([...new Set(p.newRelic.accountIds)]));
    }
    if (p.fixes !== undefined) {
      set('fixes_auto', p.fixes.auto ? '1' : '0');
      set('fixes_account_id', p.fixes.accountId ?? '');
      set('fixes_model_id', p.fixes.modelId);
    }
    if (p.investigate !== undefined) {
      set('investigate_max_tool_calls', String(p.investigate.maxToolCalls));
      set('investigate_max_minutes', String(p.investigate.maxMinutes));
      set('investigate_budget_usd', String(p.investigate.budgetUsd));
      set('incident_window_minutes', String(p.investigate.incidentWindowMinutes));
      set('investigate_related_hours', String(p.investigate.relatedHours));
      set('investigate_storm_limit', String(p.investigate.stormLimit));
    }
    // Anything that changes what a poll sees (or whether I'm on call) polls again now.
    if (
      [
        p.connection,
        p.atlassianSite,
        p.enabled,
        p.pollSeconds,
        p.offCallPollMinutes,
        p.query,
        p.teamQuery,
        p.username,
        p.region,
        p.onCallMode,
        p.manualOnCall,
        p.schedules,
      ].some((v) => v !== undefined)
    )
      this.deps.reschedule();
    this.deps.onChanged();
    return this.settings();
  }

  setSecret(name: keyof typeof SECRET_KEYS, value: string | null): OnCallSettings {
    const key = SECRET_KEYS[name];
    if (value === null) this.deps.secrets.delete(key);
    else this.deps.secrets.set(key, value.trim());
    if (name !== 'newrelic') this.deps.reschedule();
    this.deps.onChanged();
    return this.settings();
  }

  /** Undecided opsgenie.* proposals, by alert id (their source id is `<alert id>:<kind>`). */
  private proposalsByAlert(): Map<string, AlertListItem['proposals']> {
    const out = new Map<string, AlertListItem['proposals']>();
    for (const p of this.deps.repos.proposals.list({ status: 'proposed', sourceKind: 'alert', limit: 500 })) {
      const alertId = (p.sourceId ?? '').split(':')[0]!;
      out.set(alertId, [...(out.get(alertId) ?? []), { id: p.id, taskKind: p.taskKind, title: p.title, preview: p.previewMd, actor: p.actor }]);
    }
    return out;
  }

  /**
   * Retires proposals the alert overtook: any for a closed alert, and acks for an alert that is
   * already acknowledged (e.g. by auto-ack or someone else). Runs after every poll.
   */
  sweepProposals(now = Date.now()): number {
    const { repos } = this.deps;
    let n = 0;
    for (const p of repos.proposals.list({ status: 'proposed', sourceKind: 'alert', limit: 500 })) {
      const a = repos.alerts.get((p.sourceId ?? '').split(':')[0]!);
      const why =
        !a || a.status === 'closed'
          ? 'The alert closed'
          : a.acknowledged && (p.taskKind === 'opsgenie.ack' || p.taskKind === 'opsgenie.auto_ack')
            ? 'The alert is already acknowledged'
            : null;
      if (why && repos.proposals.transition(p.id, ['proposed'], 'rejected', { errorText: why, decidedAt: now })) n++;
    }
    if (n) this.deps.onChanged();
    return n;
  }

  /** My open alerts that need me, plus waiting alert proposals (the On-call nav badge). */
  attention(): number {
    const { repos } = this.deps;
    const needs = repos.alerts
      .listOpen()
      .filter((a) => a.scope === 'mine' && (alertTier(a) === 'attention' || repos.investigations.latest(a.id)?.verdict === 'needs_human')).length;
    return needs + [...this.proposalsByAlert().values()].reduce((n, l) => n + l.length, 0);
  }

  status(): OnCallStatus {
    return {
      connection: this.settings().connection,
      attention: this.attention(),
      onCall: this.deps.monitor.onCall,
      opsgenie: this.deps.monitor.state,
      aws: this.logSources?.aws() ?? [],
      awsCli: this.logSources?.awsCli() ?? { found: false, version: null },
      newRelic: this.logSources?.newRelic() ?? { health: 'not_configured', detail: null },
    };
  }

  private item(id: string, proposals = this.proposalsByAlert()): AlertListItem | null {
    const { repos } = this.deps;
    const a = repos.alerts.get(id);
    if (!a) return null;
    // An alert in an incident shares the incident's investigation.
    const incident = repos.incidents.resolve(a.incidentId);
    const inv = repos.investigations.latest(a.id) ?? (incident?.investigationId ? repos.investigations.get(incident.investigationId) : null);
    return {
      incident: incident
        ? {
            id: incident.id,
            title: incident.title,
            status: incident.status,
            alertCount: incident.alertCount,
            firstAlertId: incident.firstAlertId,
            skippedReason: incident.skippedReason,
            mergedInto: incident.mergedInto,
          }
        : null,
      ...a,
      runbook: this.decorations?.runbookFor(a.id) ?? null,
      proposals: proposals.get(a.id) ?? [],
      fix: (() => {
        const f = (incident ? repos.alertFixes.forIncident(incident.id) : repos.alertFixes.forAlert(a.id))[0];
        return f ? { id: f.id, status: f.status, prsOpened: f.prs.filter((p) => p.status === 'opened').length } : null;
      })(),
      investigation: inv
        ? {
            id: inv.id,
            alertId: inv.alertId,
            status: inv.status,
            verdict: inv.verdict,
            confidence: inv.confidence,
            cause: inv.cause,
            noteId: inv.noteId,
            finishedAt: inv.finishedAt,
            needsLogin: inv.needsLogin,
          }
        : null,
    };
  }

  list(): AlertListItem[] {
    const proposals = this.proposalsByAlert();
    return this.deps.repos.alerts.listRecent().map((a) => this.item(a.id, proposals)!);
  }

  detail(id: string): AlertDetail {
    const { repos } = this.deps;
    const alert = this.item(id);
    if (!alert) throw new Error('Unknown alert');
    const incident = repos.incidents.resolve(alert.incidentId);
    return {
      alert,
      fixes: incident ? repos.alertFixes.forIncident(incident.id) : repos.alertFixes.forAlert(id),
      notes: repos.alertNotes.list(id),
      logs: repos.alertLogs.list(id),
      investigations: this.investigationsFor(alert, incident),
    };
  }

  /**
   * The investigations an alert's drawer shows: its own and its incident's (an alert that joined
   * an incident is covered by the investigation of another alert in it), newest first.
   */
  private investigationsFor(alert: Alert, incident: Incident | null): AlertDetail['investigations'] {
    const { repos } = this.deps;
    const members = incident ? repos.incidents.alerts(incident.id) : [];
    const refs = new Map([alert, ...members].map((x) => [x.id, alertRef(x)]));
    const all = new Map<string, Investigation>();
    for (const id of refs.keys()) for (const i of repos.investigations.forAlert(id)) all.set(i.id, i);
    const covering = incident?.investigationId ? repos.investigations.get(incident.investigationId) : null;
    if (covering && !all.has(covering.id)) {
      all.set(covering.id, covering);
      const other = repos.alerts.get(covering.alertId);
      if (other) refs.set(other.id, alertRef(other));
    }
    return [...all.values()]
      .sort((x, y) => y.startedAt - x.startedAt || (y.id > x.id ? 1 : -1))
      .map((i) => ({ ...i, via: i.alertId === alert.id ? null : (refs.get(i.alertId) ?? i.alertId.slice(0, 8)) }));
  }
}
