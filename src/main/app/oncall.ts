import type { OnCallSettings } from '@shared/oncall';
import type { EventBus } from '../agents/events';
import type { Proposals } from '../autonomy/proposals';
import type { Inbox } from '../inbox/inbox';
import type { NotificationCenter } from '../inbox/notifications';
import { OnCallWrites, registerOnCallExecutors } from '../oncall/actions';
import { AlertLogSource } from '../oncall/logs/alertLogs';
import { AwsCliSource } from '../oncall/logs/awsCli';
import { CloudWatchSource, listAwsProfiles } from '../oncall/logs/cloudwatch';
import { NewRelicSource } from '../oncall/logs/newrelic';
import { NEWRELIC_KEY, OnCallMonitor, OPSGENIE_READ_KEY, OPSGENIE_WRITE_KEY } from '../oncall/monitor';
import { OnCall } from '../oncall/oncall';
import { OpsGenieClient } from '../oncall/providers/opsgenie';
import type { OnCallProvider } from '../oncall/providers/types';
import { Runbooks } from '../oncall/runbooks';
import type { MonitorScheduler } from '../platform/monitors';
import { resolveShellPath } from '../platform/shellEnv';
import { runInTerminal } from '../platform/terminal';
import { shq } from '../providers/accounts';
import type { ToolRegistry } from '../tools/registry';
import type { Core } from './context';

/**
 * Alerts: the on-call monitor with its provider clients, its (re)scheduling, the alert writes
 * and the OnCall service the views talk to.
 */
function wireOnCallAlerts(d: {
  core: Core;
  bus: EventBus;
  monitors: MonitorScheduler;
  proposals: Proposals;
  notifier: NotificationCenter;
  inbox: Inbox;
  /** The log sources are made after the OnCall service; a settings change resets CloudWatch through this. */
  resetCloudwatch(): void;
}) {
  const { repos, keyedSecrets, tracker, push } = d.core;
  const { bus, monitors, proposals, notifier, inbox } = d;

  const oncallChanged = () => {
    push.send('oncall:changed', undefined);
    inbox.changed(true);
  };
  // Smoke tests point OpsGenie at e2e/fakes/fake-opsgenie.mjs.
  const opsgenieBase = process.env.BRIAN_TEST === '1' ? (process.env.BRIAN_OPSGENIE_URL ?? null) : null;
  const onCallClients = new Map<string, OnCallProvider>();
  /** One client per credentials (they cache the account name). */
  const onCallProvider = (s: OnCallSettings, purpose: 'read' | 'write'): OnCallProvider | null => {
    const apiKey = purpose === 'write' ? (keyedSecrets.get(OPSGENIE_WRITE_KEY) ?? keyedSecrets.get(OPSGENIE_READ_KEY)) : keyedSecrets.get(OPSGENIE_READ_KEY);
    if (!apiKey) return null;
    const k = `opsgenie|${s.region}|${apiKey}`;
    let c = onCallClients.get(k);
    if (!c) onCallClients.set(k, (c = new OpsGenieClient({ apiKey, region: s.region, baseUrl: opsgenieBase })));
    return c;
  };
  const onCallMonitor = new OnCallMonitor({
    repos,
    secrets: keyedSecrets,
    provider: onCallProvider,
    tracker,
    banner: (n) => notifier.bannerNow(n),
    onEvent: (e) => bus.emit(e),
    onOnCallChanged: () => rescheduleOnCall(false),
    onChanged: oncallChanged,
  });
  const rescheduleOnCall = (runNow = true) => {
    const s = onCallMonitor.settings();
    // On call: the poll interval.
    // Off call: a tick every 60 s checks the schedule (one small request per schedule) so a shift
    // start is noticed within a minute; alerts themselves are only fetched every
    // offCallPollMinutes. With the manual switch nothing changes until it's flipped.
    const offSecs = s.onCallMode === 'schedule' ? 60 : s.offCallPollMinutes * 60;
    monitors.scheduleSeconds(onCallMonitor, s.enabled && s.hasReadKey ? (onCallMonitor.onCall.onCall ? s.pollSeconds : offSecs) : 0, runNow);
  };
  const onCallWrites = new OnCallWrites(proposals, repos);
  const oncall = new OnCall({
    repos,
    secrets: keyedSecrets,
    monitor: onCallMonitor,
    reschedule: rescheduleOnCall,
    onChanged: () => {
      d.resetCloudwatch();
      oncallChanged();
    },
  });

  return { oncallChanged, onCallProvider, onCallMonitor, rescheduleOnCall, onCallWrites, oncall };
}

/** Log sources: read-only tools for investigations (and chat/agents). */
function wireLogSources(d: {
  core: Core;
  tools: ToolRegistry;
  notifier: NotificationCenter;
  onCallMonitor: OnCallMonitor;
  oncall: OnCall;
  oncallChanged(): void;
}) {
  const { repos, keyedSecrets } = d.core;
  const { tools, notifier, onCallMonitor, oncall, oncallChanged } = d;

  const awsLoginBannered = new Set<string>();
  const cloudwatch = new CloudWatchSource({
    envs: () => onCallMonitor.settings().aws,
    // Alerts live outside the Inbox: an expired SSO session shows in On-call's health strip (Run in
    // Terminal) with one banner per expiry.
    onLogin: (env, needsLogin) => {
      if (needsLogin && !awsLoginBannered.has(env.profile)) {
        awsLoginBannered.add(env.profile);
        notifier.bannerNow({
          title: `AWS login needed: ${env.label}`,
          body: `Run aws sso login --profile ${env.profile} (On-call › Run in Terminal)`,
          target: { view: 'oncall' },
        });
      } else if (!needsLogin) awsLoginBannered.delete(env.profile);
      oncallChanged();
    },
  });
  const newrelic = new NewRelicSource({
    settings: () => onCallMonitor.settings().newRelic,
    apiKey: () => keyedSecrets.get(NEWRELIC_KEY),
    // Smoke tests point NerdGraph at e2e/fakes/fake-newrelic.mjs.
    url: process.env.BRIAN_TEST === '1' ? (process.env.BRIAN_NEWRELIC_URL ?? null) : null,
  });
  // The AWS CLI is the first choice for AWS (same `aws sso login` session as the user's terminal).
  const awsCli = new AwsCliSource({
    envs: () => onCallMonitor.settings().aws,
    shellPath: resolveShellPath,
    // Smoke tests may point at a scripted aws.
    bin: process.env.BRIAN_TEST === '1' ? (process.env.BRIAN_AWS_BIN ?? null) : null,
    onLogin: (env, needsLogin) => {
      const before = cloudwatch.envHealth().find((e) => e.label === env.label)?.health;
      cloudwatch.setEnvHealth(env.label, needsLogin);
      if (needsLogin && !awsLoginBannered.has(env.profile)) {
        awsLoginBannered.add(env.profile);
        notifier.bannerNow({
          title: `AWS login needed: ${env.label}`,
          body: `Run aws sso login --profile ${env.profile} (On-call › Run in Terminal)`,
          target: { view: 'oncall' },
        });
      } else if (!needsLogin) awsLoginBannered.delete(env.profile);
      if (before !== (needsLogin ? 'needs_login' : 'ok')) oncallChanged();
    },
  });
  void awsCli.locate();
  const alertLogSource = new AlertLogSource({ repos, health: () => ({ health: onCallMonitor.state.health, detail: onCallMonitor.state.detail }) });
  const logSources = [awsCli, cloudwatch, newrelic, alertLogSource];
  for (const src of logSources) for (const t of src.tools()) tools.register(t);
  oncall.logSources = { aws: () => cloudwatch.envHealth(), awsCli: () => awsCli.info(), newRelic: () => newrelic.health() };

  return { cloudwatch, newrelic };
}

/** Runbooks: per-alert instructions for investigations. */
function wireRunbooks(d: { core: Core }): Runbooks {
  const { repos } = d.core;

  const runbooks = new Runbooks(repos);

  return runbooks;
}

/** Each alert in On-call shows the runbook that applies to it. */
function wireRunbookDecorations(d: { core: Core; oncall: OnCall; runbooks: Runbooks }): void {
  const { repos } = d.core;
  const { oncall, runbooks } = d;

  oncall.decorations = {
    runbookFor: (alertId) => {
      const a = repos.alerts.get(alertId);
      const r = a ? runbooks.forAlert(a) : null;
      return r ? { id: r.id, name: r.name } : null;
    },
  };
}

/** What the On-call settings and health strip ask of the log sources over IPC. */
function oncallSourceExtras(d: {
  cloudwatch: CloudWatchSource;
  newrelic: NewRelicSource;
  oncall: OnCall;
  onCallMonitor: OnCallMonitor;
  oncallChanged(): void;
}) {
  const { cloudwatch, newrelic, oncall, onCallMonitor, oncallChanged } = d;

  const oncallExtras = {
    awsProfiles: () => listAwsProfiles(),
    checkSources: async () => {
      await Promise.all([cloudwatch.check(), newrelic.check()]);
      oncallChanged();
      return oncall.status();
    },
    changed: oncallChanged,
    awsLogin: async (profile: string) => {
      if (!onCallMonitor.settings().aws.some((e) => e.profile === profile))
        throw new Error(`${profile} is not one of the AWS environments in Settings › On-call`);
      await runInTerminal(`echo ${shq(`Brian: signing in to AWS profile ${profile}`)}; aws sso login --profile ${shq(profile)}`);
    },
  };

  return oncallExtras;
}

/** The proposal executors for alert writes (ack, close, notes, …). */
function wireOnCallExecutors(d: {
  core: Core;
  proposals: Proposals;
  notifier: NotificationCenter;
  onCallMonitor: OnCallMonitor;
  onCallProvider(s: OnCallSettings, purpose: 'read' | 'write'): OnCallProvider | null;
  oncallChanged(): void;
}): void {
  const { repos, tracker } = d.core;
  const { proposals, notifier, onCallMonitor, onCallProvider, oncallChanged } = d;

  registerOnCallExecutors(proposals, {
    repos,
    tracker,
    writer: () => {
      const s = onCallMonitor.settings();
      const provider = onCallProvider(s, 'write');
      if (!provider) throw new Error('No OpsGenie API key (Settings › On-call)');
      return { provider, user: s.username };
    },
    refresh: (alertId) => onCallMonitor.refresh(alertId),
    // Successes show on the alert in On-call; failures get a banner (they may cost an escalation).
    report: (p, o) => {
      if (o.error) notifier.bannerNow({ title: `Failed: ${p.title}`, body: o.error.slice(0, 200), target: { view: 'oncall' }, bypassQuiet: true });
      oncallChanged();
    },
  });
}

/**
 * On-call: alerts, log sources and runbooks, wired in the
 * order they have always been built in.
 */
export function wireOnCall(d: {
  core: Core;
  bus: EventBus;
  monitors: MonitorScheduler;
  tools: ToolRegistry;
  proposals: Proposals;
  notifier: NotificationCenter;
  inbox: Inbox;
}) {
  const alerts = wireOnCallAlerts({ ...d, resetCloudwatch: () => logs.cloudwatch.reset() });
  const { oncallChanged, onCallProvider, onCallMonitor, rescheduleOnCall, onCallWrites, oncall } = alerts;
  const logs = wireLogSources({ ...d, onCallMonitor, oncall, oncallChanged });
  const runbooks = wireRunbooks(d);
  wireRunbookDecorations({ ...d, oncall, runbooks });
  const oncallExtras = oncallSourceExtras({ cloudwatch: logs.cloudwatch, newrelic: logs.newrelic, oncall, onCallMonitor, oncallChanged });
  wireOnCallExecutors({ ...d, onCallMonitor, onCallProvider, oncallChanged });

  return { oncall, onCallMonitor, onCallWrites, rescheduleOnCall, oncallExtras, runbooks };
}

export type OnCallWiring = ReturnType<typeof wireOnCall>;
