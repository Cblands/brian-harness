import type { AlertDetail, AlertListItem, OnCallSettings, OnCallStatus } from '@shared/oncall';
import type { InvokeRequest } from '@shared/ipc';
import type { Repos } from '../db/repos/index';
import type { KeyedSecrets } from '../providers/secrets';
import type { OnCallMonitor } from './monitor';
import { NEWRELIC_KEY, OPSGENIE_READ_KEY, OPSGENIE_WRITE_KEY, alertTier, readOnCallSettings } from './monitor';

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
    // Anything that changes what a poll sees (or whether I'm on call) polls again now.
    if (
      [p.enabled, p.pollSeconds, p.offCallPollMinutes, p.query, p.teamQuery, p.username, p.region, p.onCallMode, p.manualOnCall, p.schedules].some(
        (v) => v !== undefined,
      )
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
      out.set(alertId, [...(out.get(alertId) ?? []), { id: p.id, taskKind: p.taskKind, title: p.title, preview: p.previewMd }]);
    }
    return out;
  }

  /** My open alerts that need me, plus waiting alert proposals (the On-call nav badge). */
  attention(): number {
    const { repos } = this.deps;
    const needs = repos.alerts.listOpen().filter((a) => a.scope === 'mine' && alertTier(a) === 'attention').length;
    return needs + [...this.proposalsByAlert().values()].reduce((n, l) => n + l.length, 0);
  }

  status(): OnCallStatus {
    return {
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
    return {
      ...a,
      runbook: this.decorations?.runbookFor(a.id) ?? null,
      proposals: proposals.get(a.id) ?? [],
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
    return {
      alert,
      notes: repos.alertNotes.list(id),
      logs: repos.alertLogs.list(id),
    };
  }
}
