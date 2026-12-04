import type { OnCallSettings } from '@shared/oncall';
import type { EventBus } from '../agents/events';
import type { Proposals } from '../autonomy/proposals';
import type { Inbox } from '../inbox/inbox';
import type { NotificationCenter } from '../inbox/notifications';
import { OnCallWrites, registerOnCallExecutors } from '../oncall/actions';
import { OnCallMonitor, OPSGENIE_READ_KEY, OPSGENIE_WRITE_KEY } from '../oncall/monitor';
import { OnCall } from '../oncall/oncall';
import { OpsGenieClient } from '../oncall/providers/opsgenie';
import type { OnCallProvider } from '../oncall/providers/types';
import type { MonitorScheduler } from '../platform/monitors';
import type { Core } from './context';

/**
 * Alerts: the on-call monitor with its provider clients, its (re)scheduling, the alert writes
 * and the OnCall service the views talk to.
 */
function wireOnCallAlerts(d: { core: Core; bus: EventBus; monitors: MonitorScheduler; proposals: Proposals; notifier: NotificationCenter; inbox: Inbox }) {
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
    onChanged: oncallChanged,
  });

  return { oncallChanged, onCallProvider, onCallMonitor, rescheduleOnCall, onCallWrites, oncall };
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
 * On-call: alerts and their writes, wired in the
 * order they have always been built in.
 */
export function wireOnCall(d: { core: Core; bus: EventBus; monitors: MonitorScheduler; proposals: Proposals; notifier: NotificationCenter; inbox: Inbox }) {
  const alerts = wireOnCallAlerts(d);
  const { oncallChanged, onCallProvider, onCallMonitor, rescheduleOnCall, onCallWrites, oncall } = alerts;
  wireOnCallExecutors({ ...d, onCallMonitor, onCallProvider, oncallChanged });

  return { oncall, onCallMonitor, onCallWrites, rescheduleOnCall };
}

export type OnCallWiring = ReturnType<typeof wireOnCall>;
